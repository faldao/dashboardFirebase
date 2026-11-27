import { useMemo } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { markdown } from "@codemirror/lang-markdown";

export function developmentEditorLanguage(path = "") {
  const extension = path.split(".").at(-1).toLowerCase();
  if (["js", "jsx", "mjs", "cjs", "ts", "tsx"].includes(extension)) return javascript({ jsx: ["jsx", "tsx"].includes(extension), typescript: ["ts", "tsx"].includes(extension) });
  if (["json", "jsonc"].includes(extension)) return json();
  if (["css", "scss"].includes(extension)) return css();
  if (["html", "htm"].includes(extension)) return html();
  if (["md", "mdx", "markdown"].includes(extension)) return markdown();
  return null;
}
export default function DevelopmentCodeEditor({ path, content, onChange, disabled = false }) {
  const extensions = useMemo(() => { const language = developmentEditorLanguage(path); return language ? [language] : []; }, [path]);
  return <div className={`development-code-editor ${disabled ? "is-readonly" : ""}`} role="group" aria-label={`Editor de ${path}`}>
    <CodeMirror value={content} height="420px" theme="light" extensions={extensions} editable={!disabled} readOnly={disabled}
      onChange={value => onChange(value)} indentWithTab basicSetup={{ lineNumbers: true, foldGutter: true, bracketMatching: true, highlightActiveLine: !disabled, highlightActiveLineGutter: !disabled }} />
  </div>;
}
