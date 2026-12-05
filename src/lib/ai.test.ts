import { afterEach, expect, test, vi } from "vitest";
import { AiBusy, askJson } from "./ai";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("the AI's per-minute limit says how long to wait", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  vi.stubEnv("AI_API_KEY", "test");
  const limit = (text: string) => vi.stubGlobal("fetch", async () => new Response(`{"error":{"message":"Rate limit reached ... ${text}"}}`, { status: 429 }));
  limit("Please try again in 17.2875s.");
  await expect(askJson("s", "u")).rejects.toEqual(new AiBusy(19));
  limit("Please try again in 300ms.");
  await expect(askJson("s", "u")).rejects.toMatchObject({ wait: 2 });
  limit("Slow down.");
  await expect(askJson("s", "u")).rejects.toMatchObject({ wait: 20 });
});
