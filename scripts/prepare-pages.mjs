/**
 * GitHub Pages 子路径部署的构建后处理。
 *
 * 项目中有 150+ 处模板直接写了 "/icons/..."、"/team/..." 这类绝对路径，
 * 在子路径部署（https://<user>.github.io/<repo>/）下会 404。
 * 这里对构建产物做一次前缀重写，避免逐个改动组件模板。
 *
 * 用法：node scripts/prepare-pages.mjs /kkkkkko/
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const rawBase = process.argv[2] || "/";

// 只接受 Web 根路径形式，防止 shell 把 /repo/ 转成 Windows 盘符路径
if (!/^\/[\w.@-]*\/$/.test(rawBase)) {
  console.error(`[pages] 非法 base: ${rawBase}（应形如 /repo-name/）`);
  process.exit(1);
}

const base = rawBase;
const distDir = "dist";

if (base === "/") {
  console.log("[pages] base 为根路径，无需处理");
  process.exit(0);
}

const prefixes = ["icons", "team", "box", "fish", "xyzw-runtime"];
const exts = new Set([".js", ".css", ".html"]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (exts.has(name.slice(name.lastIndexOf(".")))) out.push(full);
  }
  return out;
}

let changed = 0;
let hits = 0;

for (const file of walk(distDir)) {
  const original = readFileSync(file, "utf8");
  let text = original;

  for (const p of prefixes) {
    if (text.includes(`"${base}${p}/`)) continue;

    // 引号包裹的字符串：在 JS 与 HTML 属性中占绝大多数
    if (text.includes(`"/${p}/`)) {
      const parts = text.split(`"/${p}/`);
      hits += parts.length - 1;
      text = parts.join(`"${base}${p}/`);
    }

    // CSS 中未加引号的 url(/xxx/)
    if (text.includes(`url(/${p}/`)) {
      const parts = text.split(`url(/${p}/`);
      hits += parts.length - 1;
      text = parts.join(`url(${base}${p}/`);
    }
  }

  if (text !== original) {
    writeFileSync(file, text);
    changed += 1;
  }
}

console.log(`[pages] base=${base} 重写 ${hits} 处路径，影响 ${changed} 个文件`);
