const signs = [
  /^ {0,3}(?:```|~~~)/m,
  /^ {0,3}#{2,6} \S/m,
  /^ {0,3}\|?(?: *:?-{3,}:? *\|)+ *(?::?-{3,}:? *)?$/m,
  /\[[^\]\n]+\]\((?:https?:\/\/|mailto:|[./#])[^)\n]*\)/,
  /(?<![\w*])\*\*(?=\S)[^*\n]+(?<=\S)\*\*(?![\w*])/,
];

export const isMarkdown = (text: string) =>
  signs.some((sign) => sign.test(text));
