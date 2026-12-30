import OpenAI from "openai";

let client: OpenAI | null = null;
let madeWith: string | undefined;

/** The OpenAI client, made again when the key changes: AHI Setup can save another while the server runs. */
export function openaiClient(): OpenAI {
  if (!client || madeWith !== process.env.OPENAI_API_KEY) {
    madeWith = process.env.OPENAI_API_KEY;
    client = new OpenAI({ apiKey: madeWith });
  }
  return client;
}
