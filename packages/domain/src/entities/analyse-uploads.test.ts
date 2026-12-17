import { describe, expect, it } from "vitest";
import { selectUploadsForSteps } from "./analyse-uploads";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute));

const upload = (id: string, minute: number) => ({ id, createdAt: at(minute) });
const message = (stepNodeId: string | null, minute: number) => ({ stepNodeId, createdAt: at(minute) });

describe("selectUploadsForSteps", () => {
  const messages = [message("intake", 0), message("intake", 5), message("review", 10), message("review", 15)];
  const uploads = [upload("early", 2), upload("late", 12), upload("tail", 30)];

  it("returns every upload when no step is named", () => {
    expect(selectUploadsForSteps(uploads, messages, []).map((item) => item.id)).toEqual(["early", "late", "tail"]);
  });

  it("returns only the uploads made while a named step was current", () => {
    expect(selectUploadsForSteps(uploads, messages, ["intake"]).map((item) => item.id)).toEqual(["early"]);
    expect(selectUploadsForSteps(uploads, messages, ["review"]).map((item) => item.id)).toEqual(["late", "tail"]);
  });

  it("returns the union when several steps are named", () => {
    expect(selectUploadsForSteps(uploads, messages, ["intake", "review"]).map((item) => item.id)).toEqual([
      "early",
      "late",
      "tail",
    ]);
  });

  it("leaves out an upload made before any step spoke", () => {
    expect(selectUploadsForSteps([upload("first", -5)], messages, ["intake"])).toEqual([]);
  });

  it("follows a step the session returned to", () => {
    const revisited = [message("intake", 0), message("review", 10), message("intake", 20)];
    expect(selectUploadsForSteps([upload("again", 25)], revisited, ["intake"]).map((item) => item.id)).toEqual(["again"]);
  });

  it("ignores system messages that belong to no step when finding where a step ends", () => {
    const withSystem = [message("intake", 0), message(null, 3), message("review", 10)];
    expect(selectUploadsForSteps([upload("during", 5)], withSystem, ["intake"]).map((item) => item.id)).toEqual(["during"]);
  });

  it("reads message order, not the order the list arrives in", () => {
    const shuffled = [message("review", 10), message("intake", 0)];
    expect(selectUploadsForSteps([upload("early", 2)], shuffled, ["intake"]).map((item) => item.id)).toEqual(["early"]);
  });
});
