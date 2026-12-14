export type AiOutputBlock =
  | { type: "text"; content: string }
  | { type: "table"; headers: string[]; rows: string[][] };

function splitTableRow(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let escaped = false;
  let value = line.trim();

  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !value.endsWith("\\|")) {
    value = value.slice(0, -1);
  }

  for (const character of value) {
    if (escaped) {
      cell += character;
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (character === "|") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += character;
    }
  }
  if (escaped) cell += "\\";
  cells.push(cell.trim());
  return cells;
}

function isSeparatorRow(cells: string[]): boolean {
  return (
    cells.length >= 2 &&
    cells.every((cell) => /^:?-{3,}:?$/.test(cell))
  );
}

export function parseAiOutput(text: string): AiOutputBlock[] {
  const lines = text.split(/\r?\n/);
  const blocks: AiOutputBlock[] = [];
  let textLines: string[] = [];

  const flushText = () => {
    if (textLines.length > 0) {
      blocks.push({ type: "text", content: textLines.join("\n") });
      textLines = [];
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const headers = splitTableRow(lines[index]);
    const separators =
      index + 1 < lines.length ? splitTableRow(lines[index + 1]) : [];
    if (
      headers.length < 2 ||
      !lines[index].includes("|") ||
      !isSeparatorRow(separators) ||
      separators.length !== headers.length
    ) {
      textLines.push(lines[index]);
      continue;
    }

    flushText();
    const rows: string[][] = [];
    index += 2;
    while (
      index < lines.length &&
      lines[index].includes("|") &&
      !isSeparatorRow(splitTableRow(lines[index]))
    ) {
      const cells = splitTableRow(lines[index]);
      if (cells.length < 2) break;
      rows.push(
        Array.from(
          { length: headers.length },
          (_, cellIndex) => cells[cellIndex] || "",
        ),
      );
      index += 1;
    }
    index -= 1;
    blocks.push({ type: "table", headers, rows });
  }

  flushText();
  return blocks;
}
