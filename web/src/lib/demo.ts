import { buildOverview } from "@/lib/assistant";
import { getResources } from "@/lib/catalog/resources";
import { explainField } from "@/lib/explain";
import type {
  AssistantReply,
  ChatHistoryMessage,
  ChatMessage,
  FieldExplanation,
  FieldSummary,
  FormContext,
  FormField,
} from "@/lib/types";

type DemoLanguage = "en" | "fr";
type DemoReply = AssistantReply & Pick<ChatMessage, "demoFieldId" | "download">;

interface DemoChatInput {
  message: string | null;
  intent?: "overview" | "field";
  form?: FormContext;
  selectedField?: FieldSummary;
  previousField?: FieldSummary;
  history: ChatHistoryMessage[];
  language: DemoLanguage;
}

const STUDENT_AID_QUERY =
  /\b(?:154091|student (?:aid|loans?|grants?)|(?:school|education) funding|financial aid for students|aide financière aux étudiants|prêts étudiants|bourses étudiantes)\b/i;
const PARENT_QUERY =
  /\b(parent|parents|mother|father|maiden|surname at birth|birth surname|nom de famille.*naissance|nom de naissance)\b/i;
const SIMPLER_QUERY =
  /\b(simpler|simple|plain|easier|shorter|plus simple|simplement|facile|facilement)\b/i;
const ONE_LINE_QUERY =
  /\b(?:(?:one|1|a)(?: (?:single|short|simple))?[- ](?:line|sentence)|briefly|in brief|en une (?:seule )?(?:ligne|phrase)|brièvement)\b/i;
const REPHRASE_QUERY =
  /\b(differently|different way|different explanation|another way|explain again|tell me more|follow.?up|autrement|différemment|plus de détails)\b/i;

function isParentsBirthSurname(field: FieldSummary, formNumber?: string) {
  const passport = formNumber?.replace(/[\s_-]/g, "").toUpperCase() === "PPTC153";
  return passport && (
    /(?:^|\.)MaidenName$/i.test(field.path) ||
    /surname of parent(?:\(s\)|s)? at (?:their )?birth/i.test(field.label)
  );
}

function isStudentAidBirthDate(field: FieldSummary, formNumber?: string) {
  return formNumber === "154091" && field.page === 1 &&
    /^date of birth\b.*dd\/mmm\/yyyy/i.test(field.context?.question ?? field.label);
}

export function getDemoContextSelection(field: FormField) {
  const candidates = field.contextCandidates;
  if (!candidates?.blocks.length) return { status: "uncertain" as const };

  const normalize = (text: string) => text.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const findUniqueBlockId = (text: string) => {
    const matches = candidates.blocks.filter((block) => normalize(block.text) === normalize(text));
    return matches.length === 1 ? matches[0].id : undefined;
  };
  const questionBlockId = [field.context?.question, field.tooltip, field.label]
    .filter((text): text is string => Boolean(text?.trim()))
    .map(findUniqueBlockId)
    .find((id): id is string => Boolean(id));
  const instructions = field.context?.instructions ?? [];
  if (!questionBlockId || instructions.length > 4) return { status: "uncertain" as const };

  const instructionBlockIds = instructions.map(findUniqueBlockId);
  if (instructionBlockIds.some((id) => !id)) return { status: "uncertain" as const };
  const optionBlockIds = candidates.widgets
    .filter((widget) => widget.option !== undefined)
    .map((widget) => findUniqueBlockId(widget.option!));
  if (optionBlockIds.some((id) => !id) || new Set(optionBlockIds).size !== optionBlockIds.length) {
    return { status: "uncertain" as const };
  }
  const allBlockIds = [questionBlockId, ...instructionBlockIds, ...optionBlockIds];
  if (new Set(allBlockIds).size !== allBlockIds.length) return { status: "uncertain" as const };

  return {
    status: "resolved" as const,
    questionBlockIds: [questionBlockId],
    instructionBlockIds: instructionBlockIds as string[],
    optionBlockIds: optionBlockIds as string[],
  };
}

export function getDemoFieldExplanation(
  field: FieldSummary,
  formNumber: string | undefined,
  language: DemoLanguage,
): FieldExplanation {
  const explanation = explainField(field, formNumber);
  if (isStudentAidBirthDate(field, formNumber)) {
    return {
      ...explanation,
      contentLanguage: language,
      meaning: language === "fr" ? "La date à laquelle vous êtes né." : "The date you were born.",
      whatToEnter: language === "fr"
        ? "Inscrivez votre date de naissance avec deux chiffres pour le jour, trois lettres pour le mois et quatre chiffres pour l’année."
        : "Enter your date of birth using two digits for the day, three letters for the month, and four digits for the year.",
      formatExample: "05/JAN/2000",
      commonMistakes: [language === "fr" ? "Inscrire le mois en chiffres." : "Entering the month as a number."],
      sources: getResources(["sk-student-aid-forms"]),
    };
  }
  if (!isParentsBirthSurname(field, formNumber)) return explanation;

  if (language === "fr") {
    return {
      ...explanation,
      contentLanguage: "fr",
      meaning: "Le nom de famille que chacun de vos parents portait à la naissance.",
      whatToEnter:
        "Inscrivez le nom de famille de chacun de vos parents tel qu'il était à sa naissance; il peut différer de son nom actuel.",
      formatExample:
        "Exemple fictif : si le nom à la naissance était SMITH et le nom actuel JONES, inscrivez SMITH.",
      whereToFind:
        "Un acte de naissance détaillé indique souvent le nom des parents; sinon, demandez à un membre de votre famille.",
      keyPoints: {
        title: "À retenir",
        items: [
          "Indiquez le nom de naissance de chacun de vos parents.",
          "N'utilisez pas un nom de famille adopté plus tard.",
        ],
      },
      commonMistakes: [
        "Inscrire le nom de famille d'un parent après son mariage plutôt que son nom à la naissance.",
      ],
      sources: getResources(["passport-get-form"], language),
      grounded: false,
    };
  }

  return {
    ...explanation,
    formatExample:
      "Fictional example: if a parent's surname at birth was SMITH and their current surname is JONES, enter SMITH.",
    keyPoints: {
      title: "Keep in mind",
      items: [
        "Enter the surname each parent had when they were born.",
        "A parent's surname may have changed later, for example after marriage.",
      ],
    },
    sources: getResources(["passport-get-form"], language),
    grounded: false,
  };
}

function fieldReply(
  field: FieldSummary,
  formNumber: string | undefined,
  language: DemoLanguage,
  simpler: boolean,
  oneLine: boolean,
): DemoReply {
  const demoFieldId = field.id;

  if (oneLine) {
    const text = isParentsBirthSurname(field, formNumber)
      ? language === "fr"
        ? "Inscrivez le nom de famille de chacun de vos parents à la naissance."
        : "Enter the last name each of your parents had when they were born."
      : firstSentence(getDemoFieldExplanation(field, formNumber, language).whatToEnter);
    return { text, demoFieldId };
  }

  if (isParentsBirthSurname(field, formNumber) && simpler) {
    return {
      text: language === "fr"
        ? "En bref : inscrivez le nom de famille que chacun de vos parents avait à la naissance. N'inscrivez pas un nom qu'ils ont pris plus tard, par exemple après un mariage."
        : "In short: enter the family name each of your parents had at birth. Don't use a name they took later, for example after marriage.",
      demoFieldId,
    };
  }

  const explanation = getDemoFieldExplanation(field, formNumber, language);
  const lines = [
    `**${field.label}** (page ${field.page})`,
    explanation.meaning,
    `**${language === "fr" ? "Quoi inscrire" : "What to enter"}:** ${explanation.whatToEnter}`,
  ];
  if (explanation.formatExample) {
    lines.push(`**${language === "fr" ? "Exemple" : "Example"}:** ${explanation.formatExample}`);
  }
  if (explanation.whereToFind) {
    lines.push(`**${language === "fr" ? "Où le trouver" : "Where to find it"}:** ${explanation.whereToFind}`);
  }

  return {
    text: lines.join("\n"),
    resources: explanation.sources.slice(0, 2),
    demoFieldId,
  };
}

function firstSentence(text: string) {
  const normalized = text.replace(/\s+/g, " ").trim();
  const sentenceEnd = normalized.search(/[.!?](?:\s|$)/);
  return sentenceEnd < 0 ? normalized : normalized.slice(0, sentenceEnd + 1);
}

export function getDemoChatReply(input: DemoChatInput): DemoReply {
  const message = input.message?.trim() ?? "";
  const oneLine = ONE_LINE_QUERY.test(message);
  const simpler = SIMPLER_QUERY.test(message);
  const rephrase = REPHRASE_QUERY.test(message);
  const followUp = oneLine || simpler || rephrase;
  const earlierQuestion = followUp
    ? input.history.findLast((turn) => turn.role === "user" &&
        !ONE_LINE_QUERY.test(turn.text) && !SIMPLER_QUERY.test(turn.text) && !REPHRASE_QUERY.test(turn.text))
    : undefined;
  const formNumber = input.form?.formNumber;
  const namedField = PARENT_QUERY.test(message)
    ? input.form?.fields.find((field) => isParentsBirthSurname(field, formNumber))
    : /\b(?:birth\s*date|birthday|date of birth|date de naissance)\b/i.test(message)
      ? input.form?.fields.find((field) => isStudentAidBirthDate(field, formNumber))
      : undefined;

  if (!namedField && (STUDENT_AID_QUERY.test(message) ||
    (earlierQuestion && STUDENT_AID_QUERY.test(earlierQuestion.text) && !input.previousField && !input.selectedField))) {
    const resource = getResources(["sk-student-aid-forms"])[0];
    return {
      text: oneLine
        ? input.language === "fr"
          ? "Téléchargez la demande à temps plein 2026–2027 sur la page des formulaires d’aide financière aux étudiants de la Saskatchewan."
          : "Download the 2026–27 full-time application from Saskatchewan’s Student Aid forms page."
        : input.language === "fr"
          ? "La page du gouvernement de la Saskatchewan contient les formulaires imprimables. Téléchargez la demande à temps plein 2026–2027, puis choisissez « Ajouter un PDF » pour l’ouvrir ici."
          : "The Government of Saskatchewan's Student Aid page has the printable forms. Download the 2026–27 full-time application, then choose “Add PDF” to open it here.",
      resources: resource ? [resource] : [],
      download: {
        url: "/forms/154091_Student_Aid_Application_2026-27.pdf",
        label: input.language === "fr"
          ? "Télécharger la demande à temps plein 2026–2027 (PDF)"
          : "Download the 2026–27 full-time application (PDF)",
      },
    };
  }

  if (input.intent === "overview" && input.form) {
    if (formNumber === "154091") {
      return {
        text: input.language === "fr"
          ? "Cette demande d’aide financière s’adresse aux étudiants de niveau postsecondaire à temps plein. Sélectionnez un champ pour voir comment le remplir."
          : "This is the 2026–27 Saskatchewan Student Aid application for full-time post-secondary students. Select a field to see how to fill it in.",
      };
    }
    const overview = buildOverview(input.form);
    return {
      text: input.language === "fr"
        ? `Voici le formulaire ${overview.title}. Sélectionnez un champ pour en obtenir une explication.`
        : overview.summary,
    };
  }

  const field = namedField ?? (followUp ? input.previousField : undefined) ?? input.selectedField;

  if (field) {
    const reply = fieldReply(field, formNumber, input.language, simpler, oneLine);
    if (!simpler && !oneLine && rephrase && isParentsBirthSurname(field, formNumber)) {
      reply.text = input.language === "fr"
        ? "Le formulaire veut connaître le nom de famille que votre mère et votre père portaient à leur naissance. Il peut être différent de leur nom actuel; un acte de naissance détaillé peut vous aider à le trouver."
        : "The form asks for the family name your mother and father had at birth. It may be different from their current name; a long-form birth certificate may help you find it.";
    }
    return reply;
  }

  return {
    text: input.language === "fr"
      ? "Je peux vous aider avec le formulaire de passeport ou les formulaires d'aide financière aux étudiants de la Saskatchewan. Posez une question sur un champ ou demandez le formulaire de la Saskatchewan."
      : "I can help with the passport form or Saskatchewan Student Aid. Ask about a field or the Student Aid application.",
  };
}
