# Wiring formER to a local OpenAI-compatible engine (Strata / QFN3.8 = qwen3.8-flash-next-iq3_s)

This branch carries the minimal client-side changes that let formER's `openai`
provider talk to a **Chat Completions** endpoint (vLLM/Strata, Ollama, LM Studio…)
instead of only the hosted OpenAI **Responses** API. Verified end-to-end on
2026-12-09 against Strata 0.1.73 serving `qwen3.8-flash-next-iq3_s` (thinking
model): all 344 stock tests pass, `tsc --noEmit` clean, and the passport
(PPTC 153) flow — overview, field question, rephrase follow-up, field-explanation
panel — completes with `complete: true`.

## 1. Configuration (no code needed for this part)

`web/.env.local` (gitignored):

```
AI_PROVIDER=openai
OPENAI_BASE_URL=http://<engine-host>:8080/v1   # NEW knob read by src/lib/ai/openai.ts
OPENAI_API_KEY=<the engine key>                # any Bearer the engine accepts
OPENAI_MODEL=qwen3.8-flash-next-iq3_s
```

`OPENAI_BASE_URL` unset ⇒ behaviour is byte-identical to upstream (Responses API).
That's the compatibility guarantee: this patch only activates when you point it
at a Chat Completions server.

## 2. What changed in `src/lib/ai/openai.ts` and why

Each item below maps a Responses-API concept onto its Chat Completions equivalent,
in the order the request travels:

1. **Endpoint + body shape** — when `OPENAI_BASE_URL` is set, requests go to
   `${base}/chat/completions` with `messages:[system?, user]`, `max_tokens`,
   `tools[].function{...}`, `tool_choice`, `response_format`. The orchestration
   layer (`gemini.ts`) keeps its Gemini-shaped `GenerateContentParameters`; the
   translation lives entirely in this file.

2. **Structured output: `json_object` + schema-in-prompt, NOT `json_schema` strict.**
   Strata/vLLM grammar-constrained decoding truncates on long schemas
   (`structured_output_failed`, finish_reason=length at ~1k tokens) and the
   thinking model then answers with arbitrary keys under plain `json_object`.
   Fix: keep `response_format:{type:"json_object"}` AND append the exact JSON
   Schema to the user content ("Respond with a single JSON object exactly
   matching this JSON Schema…"). formER already validates every field of the
   parsed object client-side, so strictness is enforced at the boundary that
   can afford it. **If you wire another engine:** if it has vLLM's newer
   `json_schema` support with `strict:true` honored reliably, you can restore
   the constrained version — but measure first (see §4 gotcha 1).

3. **Response parsing** — non-streaming: `choices[0].message.{content,tool_calls}`
   → `{text, functionCalls}`; streaming: per-chunk `choices[0].delta.content`
   yields text deltas, `delta.tool_calls[]` fragments accumulate by `index`
   (`name` and `arguments` arrive in pieces) and are emitted once at `[DONE]`.

4. **finishReason mapping (required, not cosmetic).** `gemini.ts streamLogged()`
   throws unless it never sees a non-STOP finishReason — with the Responses API
   this was implicit (it threw on bad event types). Chat Completions chunks carry
   `choices[0].finish_reason`: map `"stop"|"tool_calls"` → `candidates:[{finishReason:"STOP"}]`
   on the final chunk; anything else (`length`, `content_filter`) is left unset,
   which upstream treats as "no candidates" and tolerates — tighten if you want
   hard failures there.

5. **Stream termination: `[DONE]` check BEFORE JSON.parse, then drain.**
   `[DONE]` is not JSON — parsing it throws SyntaxError (this bit us twice).
   Also don't `return` mid-stream: the generator's finally-block `reader.cancel()`
   aborts the upstream fetch and surfaces as a stream error on some Node/undici
   versions. Consume to EOF instead (`drain()`), then return.

6. **SSE tolerance** — frames with multiple `data:` lines are joined (spec-correct);
   unparseable trailing frames are skipped in chat mode (keep-alives/usage-only).

## 3. What the model sees per operation (for prompt tuning)

- `conversation-routing` → expects strict JSON `{mode, question}` (json_object + schema-in-prompt).
- `chat` → free text streamed; system instruction = formER's anti-hallucination policy.
- `field-explanation` → strict JSON with meaning/whatToEnter/keyPoints/commonMistakes.
- `lookup-planning` → forced tool call `lookup_official_information` (tool_choice: required + allowed name). QFN3.8 emits this correctly with the enum-only schema.

## 4. Gotchas found on Strata/QFN3.8 (verify before trusting another engine)

1. **json_schema strict = truncation trap** on long schemas (§2.2). Budget: even
   `max_tokens:1024` wasn't enough for grammar-constrained decode of the
   explanation schema; it's a decoder bug-class, not your token budget problem.
2. **Thinking models put reasoning in `reasoning_content`, answer in `content`.**
   We read only `content`. If an engine merges them or empties `content` when
   thinking is on, that's where to look. Don't enable extended thinking here —
   the app's own latency budget (`REQUEST_TIMEOUT_MS=60s`) includes routing +
   answer as two sequential generations.
3. **`max_tokens` semantics differ from Responses' `max_output_tokens`** (which
   included reasoning tokens; we added +4096 there). Chat Completions counts
   only visible output — no padding needed.
4. **Serper-dependent paths (`official_lookup`) still need SERPER_API_KEY.**
   Without it, government-rule questions degrade to clarification/lookup-failure
   events (by design); conversation and field-explanation paths are fully local.

## 5. Smoke test (no browser needed)

```bash
cd web && npm run dev
curl -s localhost:3000/api/explain -H 'content-type: application/json' \
  -d '{"field":{"id":"f1","path":"given_names","page":1,"type":"text","label":"Given names (first name)","section":"Part A"},"formNumber":"PPTC 153","language":"en"}'
# expect: JSON with meaning/whatToEnter/commonMistakes + curated sources

curl -sN localhost:3000/api/chat -H 'content-type: application/json' \
  -d '{"intent":"overview","language":"en","form":{"formNumber":"PPTC 153","formTitle":"Adult Passport Application","pageCount":8,"fields":[{"id":"f1","path":"given_names","page":1,"type":"text","label":"Given names","section":"Part A"}]}}'
# expect: data: delta… then {"type":"complete","complete":true}
```

`complete:true` is the health signal. `{"type":"error","code":"interrupted"}`
after deltas = stream terminated abnormally (see §2.5).

## 6. Test status on this branch

- `npm test`: 344/344 pass (unchanged — tests use fakes, don't touch the client).
- `tsc --noEmit`: clean.
- Live passport flow vs QFN3.8: overview / field question / rephrase / explain all `complete:true` (~3–9s per turn on the 256k-ctx IQ3_S rig).
