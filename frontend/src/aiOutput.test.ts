import { describe, expect, it } from "vitest";
import { parseAiOutput } from "./aiOutput";

describe("AI response structure", () => {
  it("parses Markdown tables and keeps surrounding prose", () => {
    expect(
      parseAiOutput(
        "Comparison\n| Aspect | Story 1 | Story 2 |\n| --- | :---: | ---: |\n| Evidence | RSS 1 | RSS 2 |\n\nTakeaway: the reports differ.",
      ),
    ).toEqual([
      { type: "text", content: "Comparison" },
      {
        type: "table",
        headers: ["Aspect", "Story 1", "Story 2"],
        rows: [["Evidence", "RSS 1", "RSS 2"]],
      },
      { type: "text", content: "\nTakeaway: the reports differ." },
    ]);
  });

  it("preserves escaped pipes inside table cells", () => {
    expect(
      parseAiOutput("| Feature | Detail |\n| --- | --- |\n| A \\| B | Source [RSS 1] |"),
    ).toEqual([
      {
        type: "table",
        headers: ["Feature", "Detail"],
        rows: [["A | B", "Source [RSS 1]"]],
      },
    ]);
  });

  it("leaves ordinary prose containing a pipe unchanged", () => {
    expect(parseAiOutput("Input A | Input B")).toEqual([
      { type: "text", content: "Input A | Input B" },
    ]);
  });
});
