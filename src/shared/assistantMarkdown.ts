export type AssistantMarkdownInline =
  | { type: "text"; text: string }
  | { type: "bold"; text: string };

export type AssistantMarkdownBlock =
  | { type: "paragraph"; children: AssistantMarkdownInline[] }
  | { type: "ordered-list"; items: AssistantMarkdownInline[][] }
  | { type: "bullet-list"; items: AssistantMarkdownInline[][] };

function parseInline(text: string): AssistantMarkdownInline[] {
  const children: AssistantMarkdownInline[] = [];
  const boldPattern = /\*\*(.+?)\*\*/g;
  let cursor = 0;
  for (const match of text.matchAll(boldPattern)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      children.push({
        type: "text",
        text: text.slice(cursor, index).replace(/\*\*/g, ""),
      });
    }
    children.push({ type: "bold", text: match[1] });
    cursor = index + match[0].length;
  }
  if (cursor < text.length || children.length === 0) {
    children.push({ type: "text", text: text.slice(cursor).replace(/\*\*/g, "") });
  }
  return children.filter((child) => child.text.length > 0);
}

export function parseAssistantMarkdown(text: string): AssistantMarkdownBlock[] {
  const blocks: AssistantMarkdownBlock[] = [];
  let paragraph: string[] = [];
  let listType: "ordered-list" | "bullet-list" | null = null;
  let listItems: AssistantMarkdownInline[][] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push({ type: "paragraph", children: parseInline(paragraph.join("\n")) });
    paragraph = [];
  };
  const flushList = () => {
    if (!listType || !listItems.length) return;
    blocks.push({ type: listType, items: listItems });
    listType = null;
    listItems = [];
  };

  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    const bullet = line.match(/^\s*-\s+(.+)$/);
    const nextListType = ordered ? "ordered-list" : bullet ? "bullet-list" : null;
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    if (nextListType) {
      flushParagraph();
      if (listType !== nextListType) flushList();
      listType = nextListType;
      listItems.push(parseInline((ordered ?? bullet)?.[1] ?? ""));
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();
  return blocks;
}

export function stripAssistantMarkdown(text: string): string {
  return parseAssistantMarkdown(text)
    .map((block) => {
      if (block.type === "paragraph") {
        return block.children.map((child) => child.text).join("");
      }
      return block.items
        .map((item) => item.map((child) => child.text).join(""))
        .join("\n");
    })
    .join("\n\n")
    .trim();
}
