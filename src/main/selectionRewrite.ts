export async function runSelectionRewriteFlow<T>(options: {
  instruction: string;
  selectedText: string;
  approve: (instruction: string, selectedText: string) => Promise<boolean>;
  generate: (instruction: string, selectedText: string) => Promise<T>;
}): Promise<T> {
  const instruction = options.instruction.trim();
  const selectedText = options.selectedText.trim();
  if (!instruction) throw new Error("Speak a rewrite instruction before processing selected text.");
  if (!selectedText) throw new Error("Select text in the target app before using rewrite.");
  if (!(await options.approve(instruction, selectedText))) {
    throw new Error("Selection rewrite approval is required before sending text to Groq.");
  }
  return options.generate(instruction, selectedText);
}
