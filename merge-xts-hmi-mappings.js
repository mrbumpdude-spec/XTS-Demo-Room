const fs = require("node:fs");
const path = require("node:path");

const exportPath = process.argv[2];
if (!exportPath) throw new Error("Pass the TcHmiSrv JSON export from the IPC.");

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function findSymbolTables(value) {
    if (!value || typeof value !== "object") return [];
    const tables = value.SYMBOLS?.["XtsOverview.MachineState"] ? [value.SYMBOLS] : [];
    if (value.symbol === "TcHmiSrv.Config::SYMBOLS" &&
        value.writeValue?.["XtsOverview.MachineState"]) {
        tables.push(value.writeValue);
    }
    for (const [key, child] of Object.entries(value)) {
        if (key !== "SYMBOLS") tables.push(...findSymbolTables(child));
    }
    return tables;
}

const config = readJson(exportPath);
const tables = findSymbolTables(config);
if (tables.length !== 1) {
    throw new Error("Expected one symbol table containing XtsOverview.MachineState. Use the export from the IPC serving the overview.");
}

const projectConfig = readJson(path.join(__dirname,
    "TcHmiProject1/Server/TcHmiSrv/TcHmiSrv.Config.remote.json"));
const mappings = Object.entries(projectConfig.SYMBOLS).filter(([name]) =>
    /^XtsOverview\.(MoverTrackPosition|MoverActualVelocity|MoverFault|MoverFaultCode)[1-8]$/.test(name));
if (mappings.length !== 32 || mappings.some(([, entry]) => entry.ACCESS !== 1 || entry.DOMAIN !== "ADS")) {
    throw new Error("Expected exactly 32 read-only ADS mover mappings.");
}

const productionName = "XtsOverview.ProdFeedback";
const production = projectConfig.SYMBOLS[productionName];
if (production?.ACCESS !== 1 || production.DOMAIN !== "ADS" ||
    production.MAPPING !== "PLC1::MAIN::ProdFeedback" || production.SCHEMA?.type !== "string") {
    throw new Error("Expected the read-only ADS production feedback mapping.");
}

for (const [name, entry] of mappings) tables[0][name] = entry;
tables[0][productionName] = production;
const parsed = path.parse(exportPath);
const outputPath = process.argv[3] || path.join(parsed.dir, parsed.name + ".XtsMoverMappings.json");
fs.writeFileSync(outputPath, JSON.stringify(config, null, 4) + "\n", { flag: "wx" });
console.log("Import this updated TcHmiSrv configuration with mover and production feedback mappings:", outputPath);
