import { GoogleGenAI, Type } from "@google/genai";

export class AIServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AIServiceError";
  }
}

function buildPrompt(
  topicTitle: string,
  topicDescription: string,
  existingTasks: string[],
): string {
  const alreadyPlanned = existingTasks.length > 0 ? existingTasks.join(", ") : "none";
  return [
    "Create 4 to 6 concise, actionable subtasks for a project topic.",
    "Return only a JSON array of strings, with no markdown. Avoid duplicates of existing tasks.",
    `Topic: ${topicTitle}`,
    `Description: ${topicDescription || "Not provided"}`,
    `Existing tasks: ${alreadyPlanned}`,
  ].join("\n");
}

function parseSuggestions(raw: string): string[] {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new AIServiceError("AI returned an unexpected response. Please try again.");
  }
  if (!Array.isArray(parsed)) {
    throw new AIServiceError("AI returned an unexpected response. Please try again.");
  }
  return parsed
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 160))
    .slice(0, 8);
}

async function suggestWithCerebras(
  apiKey: string,
  topicTitle: string,
  topicDescription: string,
  existingTasks: string[],
): Promise<string[]> {
  const model = process.env.CEREBRAS_MODEL || "llama3.1-8b";
  const prompt = buildPrompt(topicTitle, topicDescription, existingTasks);

  let response: Response;
  try {
    response = await fetch("https://api.cerebras.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content: "You are a clear, practical project planning assistant.",
          },
          { role: "user", content: prompt },
        ],
        temperature: 0.4,
        max_tokens: 400,
      }),
    });
  } catch {
    throw new AIServiceError("Could not reach the AI suggestion service. Please try again.");
  }

  if (!response.ok) {
    throw new AIServiceError("Could not generate suggestions right now. Please try again.");
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const content = data.choices?.[0]?.message?.content ?? "[]";
  return parseSuggestions(content);
}

async function suggestWithGemini(
  apiKey: string,
  topicTitle: string,
  topicDescription: string,
  existingTasks: string[],
): Promise<string[]> {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  const prompt = buildPrompt(topicTitle, topicDescription, existingTasks);

  try {
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: prompt,
      config: {
        systemInstruction:
          "You are a clear, practical project planning assistant. Return 4 to 6 short, actionable subtask titles.",
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.STRING,
          },
        },
      },
    });
    const text = response.text ?? "[]";
    return parseSuggestions(text);
  } catch {
    throw new AIServiceError("Could not generate suggestions right now. Please try again.");
  }
}

export async function suggestTasks(
  topicTitle: string,
  topicDescription = "",
  existingTasks: string[] = [],
): Promise<string[]> {
  const cerebrasKey = process.env.CEREBRAS_API_KEY?.trim();
  if (cerebrasKey) {
    return suggestWithCerebras(cerebrasKey, topicTitle, topicDescription, existingTasks);
  }

  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    return suggestWithGemini(geminiKey, topicTitle, topicDescription, existingTasks);
  }

  throw new AIServiceError(
    "Add GEMINI_API_KEY or CEREBRAS_API_KEY to your environment to enable AI suggestions.",
  );
}
