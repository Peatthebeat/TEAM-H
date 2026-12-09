import "server-only";

import type { GenerateContentParameters, GenerateContentResponse } from "@google/genai";

// Keep the existing orchestration's request/response shape at the provider boundary.
export type ModelResponse = Partial<Pick<GenerateContentResponse, "text" | "functionCalls" | "candidates" | "usageMetadata">>;
export interface ModelClient {
  models: {
    generateContent(params: GenerateContentParameters): Promise<ModelResponse>;
    generateContentStream(params: GenerateContentParameters): Promise<AsyncGenerator<ModelResponse>>;
  };
}

export class OpenAIRequestError extends Error {
  constructor(readonly status: number, readonly retryAt?: number) {
    super(`OpenAI request failed (HTTP ${status})`);
    this.name = "OpenAIRequestError";
  }
}

// Local/compatible endpoints (e.g. vLLM behind OPENAI_BASE_URL) use the
// Chat Completions API instead of the hosted Responses API.
const chatCompletionsBase = process.env.OPENAI_BASE_URL?.trim();

function retryAfterTime(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const retryAt = /^\d+$/.test(trimmed)
    ? Date.now() + Number(trimmed) * 1_000
    : Date.parse(trimmed);
  if (!Number.isSafeInteger(retryAt)) return undefined;
  // Date.parse also accepts non-HTTP values such as negative numbers.
  if (!/^\d+$/.test(trimmed) && new Date(retryAt).toUTCString() !== trimmed) return undefined;
  return retryAt > Date.now() ? retryAt : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function responseValue(value: unknown): ModelResponse {
  if (!isRecord(value) || value.status !== "completed" || !Array.isArray(value.output)) {
    throw new Error("The OpenAI generation did not finish successfully");
  }
  let text = "";
  const functionCalls: NonNullable<ModelResponse["functionCalls"]> = [];
  for (const item of value.output) {
    if (!isRecord(item)) throw new Error("Invalid OpenAI output");
    if (item.type === "function_call") {
      if (typeof item.name !== "string" || typeof item.arguments !== "string") {
        throw new Error("Invalid OpenAI function call");
      }
      const args: unknown = JSON.parse(item.arguments);
      if (!isRecord(args)) throw new Error("Invalid OpenAI function arguments");
      functionCalls.push({ name: item.name, args });
    } else if (item.type === "message") {
      if (!Array.isArray(item.content)) throw new Error("Invalid OpenAI message");
      for (const part of item.content) {
        if (!isRecord(part) || part.type !== "output_text" || typeof part.text !== "string") {
          throw new Error("OpenAI refused or returned unsupported content");
        }
        text += part.text;
      }
    } else if (item.type !== "reasoning") {
      throw new Error("Unsupported OpenAI output");
    }
  }
  return { text, functionCalls };
}

export function createOpenAIClient(apiKey: string): ModelClient {
  function chatCompletionsBody(params: GenerateContentParameters, stream: boolean) {
    const declarations = (params.config?.tools ?? []).flatMap((tool) =>
      "functionDeclarations" in tool ? tool.functionDeclarations ?? [] : [],
    );
    const allowed = params.config?.toolConfig?.functionCallingConfig?.allowedFunctionNames;
    return {
      model: params.model,
      messages: [
        ...(params.config?.systemInstruction
          ? [{ role: "system", content: params.config.systemInstruction }]
          : []),
        {
          role: "user",
          content: params.config?.responseJsonSchema
            ? `${params.contents}\n\nRespond with a single JSON object exactly matching this JSON Schema (all required keys present, no extra keys):\n${JSON.stringify(params.config.responseJsonSchema)}`
            : params.contents,
        },
      ],
      stream,
      max_tokens: params.config?.maxOutputTokens ?? 2_048,
      ...(declarations.length ? {
        tools: declarations.map((declaration) => ({
          type: "function",
          function: {
            name: declaration.name,
            description: declaration.description,
            parameters: declaration.parametersJsonSchema,
          },
        })),
        tool_choice: allowed?.length === 1
          ? { type: "function", function: { name: allowed[0] } }
          : "required",
      } : {}),
      ...(params.config?.responseJsonSchema ? {
        // Strata's grammar-constrained json_schema truncates on long schemas
        // (structured_output_failed). Use json_object and rely on the app's
        // own client-side validation of the shape instead.
        // Strata's grammar-constrained json_schema truncates on long schemas;
        // json_object mode lets the thinking model answer with an arbitrary key.
        // Ask for the exact shape in-prompt and validate it client-side.
        response_format: { type: "json_object" },
      } : {}),
    };
  }

  function chatCompletionsMessage(value: unknown): ModelResponse {
    const choices = isRecord(value) ? value.choices : undefined;
    const choice = Array.isArray(choices) && isRecord(choices[0])
      ? choices[0] as Record<string, unknown>
      : undefined;
    if (!choice) {
      throw new Error("The OpenAI generation did not finish successfully");
    }
    const message = isRecord(choice.message) ? choice.message : {};
    let text = typeof message.content === "string" ? message.content : "";
    const functionCalls: NonNullable<ModelResponse["functionCalls"]> = [];
    if (Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        if (!isRecord(call) || !isRecord(call.function)) continue;
        if (typeof call.function.name !== "string" || typeof call.function.arguments !== "string") continue;
        const args: unknown = JSON.parse(call.function.arguments);
        if (!isRecord(args)) throw new Error("Invalid OpenAI function arguments");
        functionCalls.push({ name: call.function.name, args });
      }
    }
    const usage = isRecord(value) && isRecord(value.usage) ? value.usage : undefined;
    return {
      text,
      functionCalls,
      ...(choice.finish_reason === "stop" || choice.finish_reason === "tool_calls"
        ? { candidates: [{ finishReason: "STOP" } as never] }
        : {}),
      ...(usage ? { usageMetadata: {
        promptTokenCount: Number(usage.prompt_tokens ?? 0),
        candidatesTokenCount: Number(usage.completion_tokens ?? 0),
        totalTokenCount: Number(usage.total_tokens ?? 0),
      } as never } : {}),
    };
  }

  async function request(params: GenerateContentParameters, stream: boolean): Promise<Response> {
    if (typeof params.contents !== "string" ||
        (params.config?.systemInstruction !== undefined && typeof params.config.systemInstruction !== "string")) {
      throw new Error("Unsupported AI prompt format");
    }
    if (chatCompletionsBase) {
      const response = await fetch(`${chatCompletionsBase.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        signal: params.config?.abortSignal,
        body: JSON.stringify(chatCompletionsBody(params, stream)),
      });
      if (!response.ok) {
        const retryAt = response.status === 429 ? retryAfterTime(response.headers.get("Retry-After")) : undefined;
        await response.body?.cancel();
        throw new OpenAIRequestError(response.status, retryAt);
      }
      return response;
    }
    const declarations = (params.config?.tools ?? []).flatMap((tool) =>
      "functionDeclarations" in tool ? tool.functionDeclarations ?? [] : [],
    );
    const allowed = params.config?.toolConfig?.functionCallingConfig?.allowedFunctionNames;
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      signal: params.config?.abortSignal,
      body: JSON.stringify({
        model: params.model,
        input: params.contents,
        instructions: params.config?.systemInstruction,
        store: false,
        stream,
        reasoning: { effort: "low" },
        // Responses budgets include reasoning tokens as well as visible output.
        max_output_tokens: (params.config?.maxOutputTokens ?? 2_048) + 4_096,
        ...(declarations.length ? {
          tools: declarations.map((declaration) => ({
            type: "function",
            name: declaration.name,
            description: declaration.description,
            parameters: declaration.parametersJsonSchema,
            strict: true,
          })),
          tool_choice: allowed?.length === 1
            ? { type: "function", name: allowed[0] }
            : "required",
          parallel_tool_calls: false,
        } : {}),
        ...(params.config?.responseJsonSchema ? {
          text: {
            format: {
              type: "json_schema",
              name: "form_response",
              strict: true,
              schema: params.config.responseJsonSchema,
            },
          },
        } : {}),
      }),
    });
    if (!response.ok) {
      const retryAt = response.status === 429 ? retryAfterTime(response.headers.get("Retry-After")) : undefined;
      await response.body?.cancel();
      throw new OpenAIRequestError(response.status, retryAt);
    }
    return response;
  }

  async function* streamContent(params: GenerateContentParameters): AsyncGenerator<ModelResponse> {
    const response = await request(params, true);
    if (!response.body) throw new Error("Empty OpenAI response stream");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const chatMode = Boolean(chatCompletionsBase);
    // Chat Completions deltas arrive fragmented; accumulate tool-call arguments.
    const toolCallArgs = new Map<number, { name: string; args: string }>();
    function chatDone(): ModelResponse {
      const functionCalls: NonNullable<ModelResponse["functionCalls"]> = [];
      for (const call of toolCallArgs.values()) {
        const args: unknown = JSON.parse(call.args || "{}");
        if (!isRecord(args)) throw new Error("Invalid OpenAI function arguments");
        functionCalls.push({ name: call.name, args });
      }
      return { candidates: [{ finishReason: "STOP" } as never], functionCalls };
    }
    // Drain the rest of the SSE body instead of returning mid-stream; cancel()
    // here aborts the upstream fetch and surfaces as a stream error in some
    // Node/undici versions. Trailing frames are consumed without parsing.
    async function drain(): Promise<void> {
      while (true) {
        const { done: readDone } = await reader.read();
        if (readDone) break;
      }
    }
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) throw new Error("OpenAI stream ended before completion");
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          if (frame.length > 1_048_576) throw new Error("OpenAI stream event too large");
          const dataLines = frame.split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart());
          if (dataLines.length === 0) continue;
          const data = dataLines.join("\n");
          // Strata sends SSE comment lines (: keep-alive) and possibly trailing
          // non-JSON frames; only parse the final data payload.
          if (chatMode && data === "[DONE]") {
            yield chatDone();
            return drain();
          }
          let event: unknown;
          try {
            event = JSON.parse(data);
          } catch {
            if (chatMode) continue;
            throw new Error("Invalid OpenAI stream event");
          }
          if (!isRecord(event)) throw new Error("Invalid OpenAI stream event");
          if (chatMode) {
            const eventChoices = event.choices;
            const delta = Array.isArray(eventChoices) && isRecord(eventChoices[0])
              ? eventChoices[0] as Record<string, unknown>
              : undefined;
            if (delta && isRecord(delta.delta)) {
              const d = delta.delta as Record<string, unknown>;
              const finish = delta.finish_reason;
              if (typeof d.content === "string" && d.content) {
                yield finish === "stop" || finish === "tool_calls"
                  ? { text: d.content, candidates: [{ finishReason: "STOP" } as never] }
                  : { text: d.content };
              } else if (finish === "stop" || finish === "tool_calls") {
                yield { candidates: [{ finishReason: "STOP" } as never] };
              }
              if (Array.isArray(d.tool_calls)) {
                for (const call of d.tool_calls) {
                  if (!isRecord(call)) continue;
                  const index = typeof call.index === "number" ? call.index : 0;
                  const acc = toolCallArgs.get(index) ?? { name: "", args: "" };
                  if (isRecord(call.function)) {
                    if (typeof call.function.name === "string") acc.name += call.function.name;
                    if (typeof call.function.arguments === "string") acc.args += call.function.arguments;
                  }
                  toolCallArgs.set(index, acc);
                }
              }
            }
            continue;
          }
          if (event.type === "response.output_text.delta") {
            if (typeof event.delta !== "string") throw new Error("Invalid OpenAI text delta");
            yield { text: event.delta };
          } else if (event.type === "response.completed") {
            responseValue(event.response);
            return;
          } else if (event.type === "error" || event.type === "response.failed" ||
                     event.type === "response.incomplete" || event.type === "response.refusal.delta") {
            throw new Error("The OpenAI generation did not finish successfully");
          }
        }
        if (buffer.length > 1_048_576) throw new Error("OpenAI stream event too large");
      }
    } finally {
      try {
        await reader.cancel();
      } finally {
        reader.releaseLock();
      }
    }
  }

  return {
    models: {
      async generateContent(params) {
        const response = await request(params, false);
        const json: unknown = await response.json();
        if (chatCompletionsBase) return chatCompletionsMessage(json);
        return responseValue(json);
      },
      async generateContentStream(params) {
        return streamContent(params);
      },
    },
  };
}
