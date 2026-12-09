const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const reference = path.resolve(root, "../Reference/XTS_Flexible_IV_Bag_Filler-main/hmi-src/xts3d");
const entry = path.join(reference, "tools/preview/preview.js");
const dependencyDir = path.join(root, ".cache/iv-line-simulation");
const live = process.argv.includes("--live");
const output = path.join(root, "TcHmiProject1/Imports",
    live ? "IVLiveProduction/index.html" : "IVLineSimulation/index.html");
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
const previewContents = source.slice(firstImport, parameters) +
    "import { mountPreview } from " + adapter + ";\n" +
    "mountPreview(host => { const MOVERS = 12;\n" +
    source.slice(setup, end).replace("document.getElementById('host')", "host") +
    "return view; }, createFillLineSim, FILLING);\n";
const liveAdapter = JSON.stringify(path.join(__dirname, "iv-production-view.mjs"));
const contents = live ? source.slice(firstImport, parameters)
    .replace(/^import .*fill-line-sim.*$/m, "") +
    "import { mountLiveProduction } from " + liveAdapter + ";\n" +
    "mountLiveProduction((host, options) => new XtsTrack3D(host, { ...options, models: { tooling, bagFull, bagEmpty } }), FILLING.stroke);" :
    previewContents;

const liveStationLabels = {
    name: "live-station-slot-labels",
    setup(build) {
        build.onLoad({ filter: /FillingStation3D\.js$/ }, args => {
            const source = fs.readFileSync(args.path, "utf8");
            const label = "labelTexture(this.kind.title, this.kind.plate)";
            if (!source.includes(label)) throw new Error("Reference filling-station label API changed.");
            return {
                contents: source.replace(label,
                    'labelTexture(this.kind.title.replace("4-UP", o.slotX.length + "-UP"), this.kind.plate)'),
                resolveDir: path.dirname(args.path)
            };
        });
    }
};

async function build() {
    const result = await esbuild.build({
        stdin: { contents, resolveDir: path.dirname(entry), sourcefile: "preview.js", loader: "js" },
        bundle: true,
        loader: { ".stl": "binary" },
        nodePaths: [path.join(dependencyDir, "node_modules")],
        plugins: live ? [liveStationLabels] : [],
        format: "iife",
        // The reference uses this only to detect direct Node.js CLI execution.
        define: { "import.meta.url": '""' },
        target: "es2022",
        minify: true,
        legalComments: "eof",
        metafile: true,
        write: false,
        outfile: "preview.js"
    });
    if (Object.keys(result.metafile.inputs).some(file => /(?:^|[\\/])src[\\/]index\.js$|PLC_Sim/i.test(file))) {
        throw new Error("The standalone bundle unexpectedly includes the reference runtime.");
    }
    fs.mkdirSync(path.dirname(output), { recursive: true });
    // A sandboxed iframe has an opaque origin. Inline the renderer so it never
    // needs a second authenticated request to the TwinCAT server.
    const script = result.outputFiles[0].text.replace(/\r\n?/g, "\n");
    if (/<\/script/i.test(script)) throw new Error("The renderer cannot be embedded safely in HTML.");
    const hash = crypto.createHash("sha256").update(script).digest("base64");
    const template = fs.readFileSync(path.join(__dirname, "iv-line-scene.html"), "utf8");
    const scene = template.replace("{{SCRIPT_HASH}}", () => hash)
        .replace("{{SCENE_SCRIPT}}", () => script);
    fs.writeFileSync(output, scene);
    console.log("Built the self-contained " + (live ? "Live Production" : "IV Line Simulation") + " page.");
}

build().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
