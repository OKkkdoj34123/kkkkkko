import { WebSocket } from "ws";

// 先让用户告诉我他们的 token 是怎么导入的
// 但我先看看浏览器 localStorage 里有没有 combUser / importMethod
const fs = require("fs");
const path = require("path");

// 前端 localStorage 存在哪？看看 .vite 或 dist
const possiblePaths = [
  path.join(process.env.APPDATA || "", "Local", "xyzw-helper"),
  path.join(process.env.USERPROFILE || "", ".xyzw-helper"),
];

console.log("=== 查找浏览器凭据 ===");
for (const p of possiblePaths) {
  try {
    if (fs.existsSync(p)) {
      console.log(`Found: ${p}`);
      console.log(fs.readdirSync(p));
    }
  } catch {}
}

console.log("\n=== 导入方式提示 ===");
console.log("你的 token 是怎么导入到前端的？");
console.log("  1) 手动粘贴 base64Token JSON");
console.log("  2) BIN 文件导入");
console.log("  3) 微信扫码");
console.log("  4) 手机号验证码");
console.log("  5) 自己的 URL 接口");
