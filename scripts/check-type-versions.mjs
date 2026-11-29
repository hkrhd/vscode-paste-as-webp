import { execFile as execFileCallback } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

// 型定義を最小対応VS Codeの実行環境に合わせ、使えないAPIで型チェックが通るのを防ぐ。
const root = process.cwd();
const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(resolve(root, "package-lock.json"), "utf8"));

function fail(message) {
    console.error(message);
    process.exit(1);
}

const vscodeEngine = packageJson.engines?.vscode;
const vscodeTypesVersion = packageJson.devDependencies?.["@types/vscode"];
if (typeof vscodeEngine !== "string" || typeof vscodeTypesVersion !== "string") {
    fail("package.json の engines.vscode または devDependencies.@types/vscode が見つかりません。");
}
const vscodeVersion = vscodeEngine.replace(/^[~^]/u, "");
if (vscodeVersion !== vscodeTypesVersion) {
    fail(`@types/vscode (${vscodeTypesVersion}) と engines.vscode (${vscodeEngine}) のバージョンが一致しません。`);
}

// 未認証のraw取得はレート制限されやすいため、ghの認証付きAPIで取得する。
async function fetchVscodeFile(path) {
    const { stdout } = await promisify(execFileCallback)("gh", [
        "api", "-H", "Accept: application/vnd.github.raw", `repos/microsoft/vscode/contents/${path}?ref=${vscodeVersion}`,
    ], { timeout: 30_000 });
    return stdout;
}

async function fetchJson(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response.json();
}

// 拡張ホストはデスクトップではElectron内蔵Node、リモートではVS Code Serverの同梱Nodeで動く。
const [vscodePackage, remoteNpmrc, electronReleases] = await Promise.all([
    fetchVscodeFile("package.json").then(JSON.parse),
    fetchVscodeFile("remote/.npmrc"),
    fetchJson("https://releases.electronjs.org/releases.json"),
]).catch(error => fail(`VS Code ${vscodeVersion} の同梱Nodeを取得できません: ${error.message}`));
const electronVersion = vscodePackage.devDependencies?.electron;
const runtimes = {
    [`Electron ${electronVersion}`]: electronReleases.find(release => release.version === electronVersion)?.node,
    "VS Code Server": /^target="(\d+\.\d+\.\d+)"$/mu.exec(remoteNpmrc)?.[1],
};
for (const [name, version] of Object.entries(runtimes)) {
    if (!/^\d+\.\d+\.\d+$/u.test(version ?? "")) fail(`VS Code ${vscodeVersion} の ${name} のNodeバージョンを特定できません。`);
}

const typesVersion = lock.packages?.["node_modules/@types/node"]?.version;
if (typeof typesVersion !== "string") fail("package-lock.json に @types/node が見つかりません。");
const [typesMajor, typesMinor] = typesVersion.split(".").map(Number);
for (const [name, version] of Object.entries(runtimes)) {
    const [major, minor] = version.split(".").map(Number);
    if (typesMajor !== major || typesMinor > minor) {
        fail([
            `@types/node (${typesVersion}) が VS Code ${vscodeVersion} の実行環境 (${name}: Node ${version}) に合っていません。`,
            `@types/node を ${major}.x かつ ${major}.${minor} 以下に更新してください。`,
        ].join("\n"));
    }
}

const runtimeSummary = Object.entries(runtimes).map(([name, version]) => `${name}: Node ${version}`).join(", ");
console.log(`OK: VS Code ${vscodeVersion} (${runtimeSummary}) と @types/vscode ${vscodeTypesVersion} / @types/node ${typesVersion} は整合しています。`);
