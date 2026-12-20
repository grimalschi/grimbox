// Small server-rendered pages: approval decisions and OAuth sign-in.
export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · grimbox</title><link rel="stylesheet" href="/ui/style.css"></head>
<body class="standalone"><main class="standalone-card">
<div class="brand"><span class="brand-mark">g</span><span>grimbox</span></div>
${body}
</main></body></html>`;
}
