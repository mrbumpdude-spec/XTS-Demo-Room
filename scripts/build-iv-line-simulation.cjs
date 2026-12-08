const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const reference = path.resolve(root, "../Reference/XTS_Flexible_IV_Bag_Filler-main/hmi-src/xts3d");
const entry = path.join(reference, "tools/preview/preview.js");
const dependencyDir = path.join(root, ".cache/iv-line-simulation");
const output = path.join(root, "TcHmiProject1/Imports/IVLineSimulation/preview.bundle.mjs");
const lock = fs.readFileSync(path.join(reference, "package-lock.json"));
const digest = crypto.createHash("sha256").update(lock).digest("hex");
const marker = path.join(dependencyDir, "lock.sha256");

fs.mkdirSync(dependencyDir, { recursive: true });
if (!fs.existsSync(marker) || fs.readFileSync(marker, "utf8") !== digest ||
    !fs.existsSync(path.join(dependencyDir, "node_modules/esbuild"))) {
    fs.copyFileSync(path.join(reference, "package.json"), path.join(dependencyDir, "package.json"));
    fs.writeFileSync(path.join(dependencyDir, "package-lock.json"), lock);
    const args = ["ci", "--no-audit", "--no-fund", "--cache", ".npm-cache"];
    if (process.argv.includes("--offline")) args.push("--offline");
    const result = spawnSync("npm", args, {
        cwd: dependencyDir, shell: process.platform === "win32", stdio: "inherit", windowsHide: true
    });
    if (result.error || result.status !== 0) throw result.error || new Error("Preview dependency restore failed");
    fs.writeFileSync(marker, digest);
}

const esbuild = require(path.join(dependencyDir, "node_modules/esbuild"));
const source = fs.readFileSync(entry, "utf8");
const setup = source.indexOf("const view = new XtsTrack3D(");
const end = source.indexOf("view.setConnected(", setup);
const firstImport = source.indexOf("import ");
const parameters = source.indexOf("const params = ", firstImport);
if (firstImport < 0 || parameters < firstImport || setup < parameters || end < setup) {
    throw new Error("The reference preview entry structure changed. Review its scene setup before rebuilding.");
}
const adapter = JSON.stringify(path.join(__dirname, "iv-line-preview.mjs"));
const contents = source.slice(firstImport, parameters) +
    "import { mountPreview } from " + adapter + ";\n" +
    "mountPreview(host => { const MOVERS = 12;\n" +
    source.slice(setup, end).replace("document.getElementById('host')", "host") +
    "return view; }, createFillLineSim, FILLING);\n";

async function build() {
    const result = await esbuild.build({
        stdin: { contents, resolveDir: path.dirname(entry), sourcefile: "preview.js", loader: "js" },
        bundle: true,
        loader: { ".stl": "binary" },
        nodePaths: [path.join(dependencyDir, "node_modules")],
        format: "iife",
        // The reference uses this only to detect direct Node.js CLI execution.
        define: { "import.meta.url": '""' },
        target: "es2022",
        minify: true,
        legalComments: "eof",
        metafile: true,
        write: false,
        outfile: output
    });
    if (Object.keys(result.metafile.inputs).some(file => /(?:^|[\\/])src[\\/]index\.js$|PLC_Sim/i.test(file))) {
        throw new Error("The standalone bundle unexpectedly includes the reference runtime.");
    }
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, result.outputFiles[0].contents);
    console.log("Built the isolated IV Line Simulation bundle for local HMI use.");
}

build().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
