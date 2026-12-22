// Small pages the hub renders itself: deciding an approval request and signing in for OAuth.
export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

// The look of the web interface, as far as these pages need it.
const STYLE = `
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#f7f7f5;color:#37352f;
  font:14px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:520px;background:#fff;border:1px solid #e9e9e7;border-radius:12px;padding:28px;
  box-shadow:0 1px 2px rgb(15 15 15/.04),0 8px 24px rgb(15 15 15/.06)}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;margin-bottom:22px}
.brand-mark{display:grid;place-items:center;width:22px;height:22px;border-radius:5px;background:#37352f;color:#fff;font-size:12px}
h1{font-size:20px;line-height:1.3;margin:0 0 8px;letter-spacing:-.018em}
p{margin:0 0 12px}
.muted{color:#787774}
code,pre{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:12.5px}
code{background:#f1f1ef;border-radius:4px;padding:1px 5px}
pre.code{background:#f7f7f5;border-radius:8px;padding:12px;overflow:auto;max-height:320px;margin:0 0 16px}
.label{font-size:13px;font-weight:600;margin:16px 0 6px}
dl.facts{display:grid;grid-template-columns:110px 1fr;gap:6px 12px;margin:16px 0}
dl.facts dt{color:#787774}
dl.facts dd{margin:0}
.badge{display:inline-block;border-radius:4px;padding:0 6px;font-size:12px;line-height:20px;background:#f1f1ef;color:#6b6a66}
.badge.ok{background:#edf3ec;color:#3d7858}
.badge.bad{background:#fdebec;color:#c8423d}
.field{display:flex;flex-direction:column;gap:6px;margin:16px 0;font-size:13px;font-weight:500}
input{font:inherit;height:34px;border:1px solid #dededb;border-radius:8px;padding:0 10px;outline:none}
input:focus{border-color:#2383e2;box-shadow:0 0 0 3px rgb(35 131 226/.25)}
.row-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:20px}
.btn{font:inherit;font-weight:500;height:34px;border-radius:8px;padding:0 14px;border:1px solid #e9e9e7;background:#fff;color:#37352f;cursor:pointer}
.btn.primary{background:#2383e2;border-color:#2383e2;color:#fff}
.btn.danger{background:#fdebec;border-color:#fdebec;color:#c8423d}
.error-box{background:#fef5f5;border:1px solid #f7d4d3;color:#a83a36;border-radius:8px;padding:10px 12px}
a{color:#2383e2}
`;

export function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · grimbox</title><style>${STYLE}</style></head>
<body><main>
<div class="brand"><span class="brand-mark">_</span><span>grimbox</span></div>
${body}
</main></body></html>`;
}
