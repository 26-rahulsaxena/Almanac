import { expect, test, vi } from "vitest";
vi.mock("./db", () => ({ sql: () => [] }));
vi.mock("./ai", () => ({ askJson: vi.fn(), hasAi: () => false }));
const { parseKinds } = await import("./title-kinds");

test("only known ids and kinds are taken from the AI's answer", () => {
  const keys = ["maths ka paper", "bhaiya ki shaadi"];
  expect(parseKinds({ kinds: [{ id: 1, kind: "deadline" }, { id: 2, kind: "party" }, { id: 3, kind: "work" }, { id: "1", kind: "work" }] }, keys)).toEqual([["maths ka paper", "deadline"]]);
  expect(parseKinds({ kinds: "nope" }, keys)).toEqual([]);
  expect(parseKinds(null, keys)).toEqual([]);
});
