export function formatTranscriptText(document: {
  clock: string;
  language: string | null;
  words: Array<{ word: string; start: number; end: number }>;
}): string {
  const paragraphs: string[] = [];
  let group: typeof document.words = [];
  let start = 0;
  const flush = () => {
    if (!group.length) return;
    paragraphs.push(
      `[${Math.floor(start / 60)}:${String(Math.floor(start % 60)).padStart(2, "0")}] ${group.map((w) => w.word.trim()).join(" ")}`,
    );
    group = [];
  };
  for (const word of document.words) {
    if (
      group.length &&
      (word.start - start >= 12 ||
        word.start - group[group.length - 1]!.end > 1.5)
    )
      flush();
    if (!group.length) start = word.start;
    group.push(word);
    if (/[.!?]$/.test(word.word.trim())) flush();
  }
  flush();
  return `Transcript · ${document.clock} clock${document.language ? ` · ${document.language}` : ""}\n\n${paragraphs.join("\n\n") || "No transcript is available yet."}\n`;
}
