const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = name => fs.readFileSync(path.join(root, name), "utf8").replace(/^\uFEFF/, "");
const main = read("Main/POUs/MAIN.TcPOU");
const hmiRoot = "TcHmiProject1/";
const machineStates = {
    MS_DISABLED: 0, MS_INITIALIZING: 10, MS_ENABLED: 20, MS_RUN: 30, MS_STOPPING: 40,
    MS_STOPPED: 50, MS_DISABLING: 60, MS_ERROR: 70, MS_DEBUG: 80
};

// Exercise the changed ST directly using a narrow translation and mocked motion/TON blocks.
// TwinCAT compilation and real motion remain separate from these scan tests.
function translate(st) {
    const cases = [];
    return st.replace(/\(\*[\s\S]*?\*\)|\/\/[^\n]*/g, "")
        .replace(/\bT#(\d+)MS\b/g, "$1")
        .replace(/\b(IN|PT)\s*:=\s*/g, "")
        .replace(/\bCASE\s+(\w+)\s+OF\b/g, (_, variable) => {
            cases.push(false);
            return "switch (" + variable + ") {";
        })
        .replace(/^\s*((?:\w+(?:\.\w+)?\s*,\s*)*\w+(?:\.\w+)?)\s*:(?!=)/gm, (_, labels) => {
            const previous = cases.at(-1);
            cases[cases.length - 1] = true;
            return (previous ? "break;\n" : "") + labels.split(",").map(x => "case " + x.trim() + ":").join("\n");
        })
        .replace(/\bEND_CASE\b/g, "break; }")
        .replace(/\bFOR (\w+) := (.+?) TO (.+?) DO/g, "for ($1 := $2; $1 <= $3; $1++) {")
        .replace(/\bEXIT;/g, "break;")
        .replace(/\bEND_FOR\b/g, "}")
        .replace(/\b(IF|ELSIF)\s+([\s\S]*?)\bTHEN\b/g, (_, keyword, expression) =>
            (keyword === "ELSIF" ? "} else if" : "if") + " (" + expression + ") {")
        .replace(/\bELSE\b/g, "} else {")
        .replace(/\bEND_IF\b/g, "}")
        .replace(/<>/g, "!==")
        .replace(/(?<![:!<>=])=(?!=)/g, "===")
        .replace(/REF===|:=/g, "=")
        .replace(/\bAND(?:_THEN)?\b/g, "&&").replace(/\bOR\b/g, "||").replace(/\bNOT\b/g, "!")
        .replace(/\bTRUE\b/g, "true").replace(/\bFALSE\b/g, "false")
        .replace(/\btrack\b/gi, "Track").replace(/\bsystem\b/gi, "System");
}

function execute(st) {
    // Translate each CASE independently; the exercised ST uses one CASE per block.
    return new Function("scope", "with (scope) {\n" + translate(st) + "\n}");
}

function action(name) {
    return main.match(new RegExp('<Action Name="' + name + '"[\\s\\S]*?<ST><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></ST>'))[1];
}

function simulate() {
    const cycle = execute(main.match(/<Implementation>\s*<ST><!\[CDATA\[([\s\S]*?)\]\]><\/ST>/)[1]);
    const stationLogic = execute(action("StationLogic"));
    const batchLogic = execute(action("IVBatchLogic"));
    const confirmPosition = execute(main.match(/<Method Name="ProductionMoverAtSlot"[\s\S]*?<ST><!\[CDATA\[([\s\S]*?)\]\]><\/ST>/)[1].replace("CurrentTrack^.Id", "CurrentTrack.Id"));
    const productionScan = execute(main.match(/<Method Name="ProductionScan"[\s\S]*?<ST><!\[CDATA\[([\s\S]*?)\]\]><\/ST>/)[1]);
    let pendingMoves = [];
    let recoveryQueue = [];
    const s = {
        MainStateMachine_enum: machineStates, GVL: { NUM_MOVERS: 8, TRACK_LENGTH: 3000 },
        MainCommands: {}, Requests: {}, MainState: 0, DisablePending: false, RestartRequiresDisable: false,
        DisableComplete: false, DemoModeRequest: -1, RequestedDemoMode: -1, DemoMode: 0, IVStep: 0,
        IVBatchOccupied: 0, IVCompletedBatches: 0, IVDownstreamBusy: false, IVAssigned: [0, 0, 0, 0, 0],
        ProdPhase: [0, 0], ProdOccupied: [0, 0], ProdProduct: Array(9).fill(0), ProdBatches: 0, ProdBags: 0,
        ProdOwner: Array(19).fill(0), ProdAdmitted: Array(9).fill(false), PurgeToLoad: false,
        ProdLoadTime: 250, ProdSettleTime: 50, ProdDockTime: 500, ProdN2Time: 1000,
        ProdLiquidTime: 1500, ProdRetractTime: 500, ProdDropTime: 300,
        moverId: 0, slot: 0, destination: 0, stage: 0, firstSlot: 0, arrived: null, duration: 0,
        InitialParameterSet: {}, UINT_TO_USINT: Number, TIME_TO_UDINT: Number,
        ProdFeedback: "", CONCAT: (a, b) => a + b, USINT_TO_STRING: String, UINT_TO_STRING: String, UDINT_TO_STRING: String,
        IVStationMover: null, BatchRelease: false, IVSlot: 0, nextStation: 4, i: 0,
        mediumVelocity: 800, lowVelocity: 200, highVelocity: 1200, clock: 0,
        Track: [{}], PositionTrigger: [{}, {}, {}], dispatched: [], released: [], queueReturns: 0,
        Station: Array.from({ length: 19 }, (_, id) => ({ id, Position: id === 5 ? 160 : id * 120, TrackId: 1, MoverInPosition: false })),
        Mover: Array.from({ length: 9 }, (_, id) => ({
            id, Ready: true, Busy: false, InGroup: false, Error: false,
            TrackInfo: { TrackPosition: 2900 }, CurrentTrack: { Id: 1 },
            AxisReference: { Status: { NotMoving: true }, NcToPlc: { ActVelo: 0, SetVelo: 0 } },
            SetVelocity() {},
            MoveToStation(station) {
                if (station.id >= 2) s.dispatched.push(station.id);
                if (s.DemoMode === 2) {
                    for (const origin of s.Station) if (origin.CurrentMover?.id === id) origin.MoverInPosition = false;
                    s.Mover[id].Busy = true;
                    assert(!pendingMoves.some(item => item.slot === station.id));
                    pendingMoves.push({ slot: station.id, id, at: s.clock + (station.id >= 12 && station.id <= 14 ? 240 : 100) });
                }
            },
            MoveVelocity(speed) { assert.equal(speed, 500); s.released.push(id); }
        })),
        ADR: mover => mover, Registering() {}, Initializing() {}
    };
    const declarations = main.match(/VAR CONSTANT([\s\S]*?)END_VAR/)[1];
    for (const [, name, numeric] of declarations.matchAll(/(\w+)\s*:\s*(?:INT|TIME)\s*:=\s*(?:T#)?(-?\d+)(?:MS)?\s*;/g)) {
        s[name] = Number(numeric);
    }
    const timer = () => {
        let start;
        function run(input, duration) {
            if (!input) start = undefined;
            else start ??= s.clock;
            run.ET = input ? Math.min(duration, s.clock - start) : 0;
            if (duration !== undefined) run.PT = duration;
            run.Q = input && s.clock - start >= duration;
        }
        run.Q = false; run.ET = 0; run.PT = 0;
        return run;
    };
    s.StationTimer = Array.from({ length: 3 }, timer);
    s.IVStepTimer = timer();
    s.ProdFillTimer = [timer(), timer()];
    s.ProdLoadTimer = timer();
    s.ProdDropTimer = timer();
    const group = {
        IsAllTrackReady: true, IsAllMoversReady: true, IsAllMoversHalted: true, IsAllMoversDisabled: true,
        EnableAll() {}, ActivateAllTrack() {}, HaltAll() { pendingMoves = []; recoveryQueue = []; }, ApplyAllParameterSet() {}, DisableAll() { for (const mover of s.Mover) mover.Busy = false; },
        SetAllVelocity() { return this; },
        MoveAllToStation(station) { if (s.DemoMode === 2) {
                assert.equal(station.id, 5);
                pendingMoves = [];
                recoveryQueue = [8, 1, 6, 2, 7, 4, 5, 3];
                for (const position of s.Station) position.MoverInPosition = false;
                for (const mover of s.Mover) {
                    mover.TrackInfo.TrackPosition = 2900;
                    mover.Busy = true;
                }
            } else {
                assert.equal(station.id, 0); s.queueReturns++;
            } }
    };
    s.System = { CompleteMoverList: group, GroupError: false, AllMotorModulesReady: true, GroupEnabled: true,
        ResetStatistics() {}, Cyclic() {} };
    s.ProductionMoverAtSlot = (moverId, slot) => {
        const scope = Object.assign(Object.create(s), {
            moverId, slot, distance: 0, ProductionMoverAtSlot: false, ABS: Math.abs, MIN: Math.min
        });
        confirmPosition(scope);
        return scope.ProductionMoverAtSlot;
    };
    s.ProductionArrived = slot => s.ProductionMoverAtSlot(s.ProdOwner[slot], slot);
    s.ProductionScan = () => productionScan(s);
    s.StationLogic = () => stationLogic(s);
    s.IVBatchLogic = () => batchLogic(s);
    // ST structure assignment copies values; JavaScript assignment aliases.
    let sampledRequests;
    Object.defineProperty(s, "Requests", {
        set(value) { sampledRequests = { ...value }; },
        get() { return sampledRequests; }
    });
    s.scan = (elapsed = 1) => {
        s.clock += elapsed;
        if (s.MainState === machineStates.MS_RUN && s.DemoMode === 2) {
            for (const move of pendingMoves.filter(move => move.at <= s.clock)) s.place(move.slot, move.id);
            pendingMoves = pendingMoves.filter(move => move.at > s.clock);
            if (recoveryQueue.length && !s.Station[5].MoverInPosition) s.place(5, recoveryQueue.shift());
        }
        cycle(s);
        assert.equal(s.MainCommands.Stop, false);
    };
    s.place = (station, mover, occupied = true) => {
        Object.assign(s.Station[station], { MoverInPosition: occupied, CurrentMover: s.Mover[mover] });
        if (occupied) {
            s.Mover[mover].TrackInfo.TrackPosition = s.Station[station].Position;
            s.Mover[mover].Busy = false;
        }
    };
    s.collect = (count = 3) => {
        for (let index = 0; index < count; index++) {
            s.place(1, index + 1);
            s.scan();
            s.scan(250);
            s.place(1, index + 1, false);
            s.place(4 - index, index + 1);
            s.scan();
        }
    };
    s.start = () => {
        s.MainCommands.Start = true;
        s.scan();
        assert.equal(s.MainState, 30);
    };
    s.ivReady = () => {
        s.DemoModeRequest = 1;
        s.scan();
        assert.equal(s.DemoMode, 1);
        s.MainState = 20;
        s.start();
    };
    s.finishFill = () => {
        s.scan(); s.scan(500);
        s.scan(); s.scan(1500);
        s.scan(); s.scan(500);
        assert.equal(s.IVStep, 40);
    };
    return s;
}

test("Classic defaults to 750 ms dwell and preserves 4 → 3 → 2 dispatch", () => {
    const s = simulate();
    assert.equal(s.DemoMode, 0);
    s.MainState = 20;
    s.start();
    s.collect();
    assert.deepEqual(s.dispatched, [4, 3, 2]);
    s.DemoModeRequest = 1;
    s.scan(749);
    assert.equal(s.DemoMode, 0);
    assert.equal(s.DemoModeRequest, -1);
    assert.deepEqual(s.released, []);
    s.scan();
    assert.deepEqual(s.released, [3, 2, 1]);
    assert.equal(s.IVCompletedBatches, 0);
});

test("IV fills only assigned movers, holds downstream, and releases once", () => {
    const s = simulate();
    s.ivReady();
    s.IVDownstreamBusy = true;
    s.collect(2);
    assert.equal(s.IVBatchOccupied, 2);
    assert.equal(s.IVStep, 0);
    s.place(1, 3);
    s.scan(); s.scan(250);
    s.place(1, 3, false);
    s.place(2, 8);
    s.scan();
    assert.equal(s.IVBatchOccupied, 2);
    s.place(2, 3);
    s.scan();
    assert.equal(s.IVStep, 10);
    s.finishFill();
    s.scan(10000);
    assert.deepEqual(s.released, []);
    assert.equal(s.IVCompletedBatches, 0);
    s.IVDownstreamBusy = false;
    s.scan();
    assert.deepEqual(s.released, [3, 2, 1]);
    assert.equal(s.IVCompletedBatches, 1);
    s.scan(10000);
    assert.deepEqual(s.released, [3, 2, 1]);
    for (const station of [2, 3, 4]) s.place(station, 1, false);
    s.scan();
    assert.equal(s.IVStep, 0);
});

test("IV releases without a hold when downstream is already ready", () => {
    const s = simulate();
    s.ivReady();
    s.collect();
    s.finishFill();
    s.scan();
    assert.equal(s.IVCompletedBatches, 1);
    assert.deepEqual(s.released, [3, 2, 1]);
});

test("Clearing downstream busy after Stop cannot release a filled batch", () => {
    const s = simulate();
    s.ivReady();
    s.IVDownstreamBusy = true;
    s.collect();
    s.finishFill();
    s.MainCommands.Stop = true;
    s.scan();
    s.IVDownstreamBusy = false;
    s.scan();
    s.scan(10000);
    assert.equal(s.MainState, 50);
    assert.deepEqual(s.released, []);
    s.start();
    s.scan(10000);
    assert.deepEqual(s.released, []);
    assert.equal(s.IVCompletedBatches, 0);
});

test("Stop during dispense clears timers and requires fresh Start and a fresh batch", () => {
    const s = simulate();
    s.ivReady();
    s.collect();
    s.scan(); s.scan(500); s.scan(); s.scan(900);
    assert.equal(s.IVStep, 20);
    s.IVDownstreamBusy = true;
    s.MainCommands.Stop = true;
    s.scan();
    assert.equal(s.IVStep, 0);
    assert.deepEqual(s.IVAssigned.slice(2), [0, 0, 0]);
    s.IVDownstreamBusy = false;
    s.scan(10000);
    assert.equal(s.MainState, 50);
    assert.deepEqual(s.released, []);
    s.start();
    s.scan(10000);
    assert.equal(s.queueReturns, 2);
    assert.deepEqual(s.released, []);
    for (const station of [2, 3, 4]) s.place(station, 1, false);
    s.collect();
    assert.equal(s.IVStep, 10);
    s.finishFill();
    s.scan();
    assert.equal(s.IVCompletedBatches, 1);
});

test("Group fault defeats a pending handover and requires Disable then Enable", () => {
    const s = simulate();
    s.ivReady();
    s.collect();
    s.finishFill();
    s.System.GroupError = true;
    s.scan();
    s.scan();
    assert.equal(s.MainState, 50);
    assert.equal(s.RestartRequiresDisable, true);
    s.System.GroupError = false;
    s.MainCommands.Start = true;
    s.scan();
    assert.equal(s.MainState, 50);
    assert.equal(s.IVCompletedBatches, 0);
    s.DemoModeRequest = 0;
    s.scan();
    assert.equal(s.DemoMode, 0);
    s.MainCommands.Disable = true;
    s.scan(); s.scan();
    assert.equal(s.MainState, 0);
    s.MainCommands.Enable = true;
    s.scan(); s.scan();
    assert.equal(s.MainState, 20);
    assert.equal(s.RestartRequiresDisable, false);
    s.start();
    assert.deepEqual(s.released, []);
});

test("HMI verifies 55 values, all four mover families, and reconnect without writes", () => {
    const server = "Server/TcHmiSrv/TcHmiSrv.Config.";
    const standard = JSON.parse(read(hmiRoot + server + "default.json")).SYMBOLS;
    const remote = JSON.parse(read(hmiRoot + server + "remote.json")).SYMBOLS;
    const prefix = "XtsOverview.";
    for (let row = 1; row <= 8; row++) {
        const idx = row - 1;
        const members = {
            MoverTrackPosition: "MoverData::Position[" + idx + "]",
            MoverActualVelocity: "MAIN::Mover[" + idx + "]::AxisReference::NcToPlc::ActVelo",
            MoverFault: "MoverData::Error[" + idx + "]",
            MoverFaultCode: "MoverData::ErrorID[" + idx + "]"
        };
        for (const [name, mapping] of Object.entries(members)) {
            const alias = prefix + name + row;
            assert.equal(standard[alias].MAPPING, "PLC1::" + mapping);
            assert.equal(standard[alias].ACCESS, 1);
            assert.deepEqual(remote[alias], standard[alias]);
        }
    }
    const page = read(hmiRoot + "Pages/XtsDiagnostics.content");
    assert.deepEqual([...page.matchAll(/<th scope="row">(\d+)<\/th>/g)].map(m => +m[1]), [1, 2, 3, 4, 5, 6, 7, 8]);
    for (const name of ["DemoMode", "DemoModeRequest", "IVStep", "IVBatchOccupied", "IVDownstreamBusy", "IVCompletedBatches", "ProdFeedback"]) {
        assert.deepEqual(remote[prefix + name], standard[prefix + name]);
    }
    const sample = {};
    const events = {};
    const fields = {};
    const enabled = {};
    const nativeText = {};
    const sceneMessages = [];
    const sceneRoutes = [];
    const waitingPanel = { dataset: {} };
    const writes = [];
    let ready = true;
    let poll;
    let clock = 100;
    const data = (name, value) => { sample[prefix + name] = value; };
    for (const [name, mapping] of Object.entries(standard)) {
        if (mapping.SCHEMA?.type) sample[name] = { boolean: false, integer: 0, number: 0, string: "" }[mapping.SCHEMA.type];
    }
    data("DemoModeRequest", -1);
    const ctx = {
        performance: { now: () => clock },
        document: {
            getElementById(id) {
                if (id === "XtsBatchWaiting") return waitingPanel;
                if (id === "LiveProductionFrame") return { contentWindow: { postMessage: msg => sceneMessages.push(msg) } };
                return {
                    querySelector(key) {
                        if (id === "StartPage" && /data-field="(sequence|batch|demo-mode|iv-process)"|data-station=/.test(key)) return null;
                        return fields[key] ??= { textContent: "", dataset: {} };
                    }
                };
            }
        },
        setInterval: fn => (poll = fn, 1), clearInterval() {}, setTimeout: () => 1, clearTimeout() {},
        TcHmi: {
            Errors: { NONE: 0 }, EventProvider: { register: (name, fn) => { events[name] = fn; } },
            Controls: { get: name => ({
                setIsEnabled: on => { enabled[name] = on; },
                setText: text => { nativeText[name] = text; },
                setTargetContent: path => { if (name === "XtsTrackRegion") sceneRoutes.push(path); }
            }) },
            Server: {
                isReady: () => ready,
                readSymbolEx(keys, _, callback) {
                    assert.equal(keys.length, 55);
                    assert.equal(new Set(keys).size, 55);
                    assert(keys.every(key => key in sample));
                    callback({ error: 0, response: { commands: keys.map(symbol => ({ symbol, readValue: sample[symbol] })) } });
                    return 1;
                },
                writeSymbolEx(symbol, value, _, callback) {
                    writes.push([symbol, value]);
                    callback({ error: 0, response: { commands: [{ symbol }] } });
                    return 2;
                }
            }
        }
    };
    vm.runInNewContext(read(hmiRoot + "Pages/XtsOverview.js"), ctx);
    events["StartPage.onAttached"]();
    assert.deepEqual(writes, []);
    assert.equal(enabled.XtsDemoIV, true);
    events["XtsDemoIV.onPressed"]();
    assert.deepEqual(writes, [[prefix + "DemoModeRequest", 1]]);
    data("DemoMode", 1); data("MachineState", 30); data("IVBatchOccupied", 2);
    clock += 350; poll();
    assert.equal(nativeText.XtsBatchWaiting, "Waiting for third carrier");
    assert.equal(waitingPanel.dataset.wait, "collecting");
    assert.equal(enabled.XtsDemoClassic, false);
    events["XtsDemoHold.onPressed"]();
    assert.deepEqual(writes.at(-1), [prefix + "IVDownstreamBusy", true]);
    assert.equal(enabled.XtsCommandStop, true);
    data("IVStep", 40); data("IVDownstreamBusy", true);
    clock += 350; poll();
    assert.equal(nativeText.XtsBatchWaiting, "Fill complete · waiting for downstream");
    assert.equal(waitingPanel.dataset.wait, "downstream");
    ready = false; poll();
    assert(Object.values(enabled).every(on => on === false));
    events["XtsDemoHold.onPressed"]();
    ready = true; clock += 350; poll();
    assert.equal(writes.length, 2);
    assert.equal(fields['[data-field="connection"]'].textContent, "PLC data live");
    events["XtsDiagnostics.onAttached"]();
    events["StartPage.onDetached"]();
    poll();
    assert.equal(fields['[data-mover-position="8"]'].textContent, "0.0");
    events["XtsCommandStop.onPressed"]();
    assert.equal(writes.length, 2);
    events["XtsDiagnostics.onDetached"]();
    data("MachineState", 50);
    data("ProdFeedback", "30,50,3,3,7,21,0,1,2,3,4,0,1,4");
    events["StartPage.onAttached"]();
    assert.equal(enabled.XtsDemoProduction, true);
    events["XtsDemoProduction.onPressed"]();
    assert.deepEqual(writes.at(-1), [prefix + "DemoModeRequest", 2]);
    data("DemoMode", 2); data("MachineState", 30); data("IVDownstreamBusy", true);
    clock += 350; poll();
    assert.match(nativeText.XtsBatchStation2, /3\/3.*Dispensing/);
    assert.equal(nativeText.XtsBatchWaiting, "Liquid complete · downstream held");
    assert.equal(enabled.XtsDemoProduction, false);
    assert.equal(sceneRoutes.at(-1), "Pages/LiveProduction.content");
    assert.equal(sceneMessages.length, 0); // Old PLC snapshot has no timing or membership.
    data("ProdFeedback", "30,50,3,3,7,21,0,1,2,3,4,0,1,4,500,1000,0,0,1,2,3,4,5,6");
    clock += 350; poll();
    assert.match(nativeText.XtsBatchStation2, /50%/);
    assert.equal(sceneMessages.length, 1);
    assert.deepEqual(Array.from(sceneMessages[0].sample.stages[0].owners), [1, 2, 3]);
    assert.equal(sceneMessages[0].sample.positions.length, 8);
    events["ProductionCamera_liquid.onPressed"]();
    assert.equal(sceneMessages.at(-1).camera, "liquid");
    assert.deepEqual(writes.at(-1), [prefix + "DemoModeRequest", 2]);
    events["XtsDiagnostics.onAttached"]();
    assert.equal(fields['[data-mover-product="8"]'].textContent, "Ready for discharge");
});

test("Live Demo hosts the Beckhoff XTS control and keeps operator diagnostics separate", () => {
    const live = read(hmiRoot + "Pages/StartPage.content");
    const track = read(hmiRoot + "Pages/XtsTrack.content");
    const diag = read(hmiRoot + "Pages/XtsDiagnostics.content");
    assert.match(live, /id="XtsTrackRegion"[^>]*data-tchmi-target-content="Pages\/XtsTrack.content"/);
    assert.match(track, /data-tchmi-type="TcHmi\.XTS\.Controls\.XtsView"/);
    assert.match(track, /"TextType": "MoverId"/);
    assert.match(track, /data-tchmi-displayStations="false"/);
    const target = track.match(/data-tchmi-targetName="([^"]+)"/)[1];
    for (const [profile, netid] of [["default", "169.254.28.94.1.1"], ["remote", "127.0.0.1.1.1"]]) {
        const file = "Server/TcXtsHmiServerExtension/TcXtsHmiServerExtension.Config." + profile + ".json";
        assert.equal(JSON.parse(read(hmiRoot + file)).TARGET_SYSTEMS[target].NETID, netid);
    }
    const batch = live.slice(live.indexOf('id="XtsBatchPanel"'), live.indexOf('id="XtsOverviewFooter"'));
    assert.match(batch, /TcHmi\.Controls\.Beckhoff\.TcHmiTextblock/);
    assert.match(batch, /id="XtsDemoHold"/);
    assert.doesNotMatch(live, /<tbody>|data-field="data-diagnostics"/);
    assert.match(diag, /<tbody>/);
    assert.match(diag, /data-field="data-diagnostics"/);
});

test("PLC production scan transfers ordered movers, overlaps work, and clears downstream hold", () => {
    const s = simulate();
    s.MainState = machineStates.MS_STOPPED;
    s.DemoModeRequest = 2;
    s.scan();
    assert.equal(s.DemoMode, 2);
    s.IVDownstreamBusy = true;
    s.start();
    let concurrent = false;
    let partial = false;
    for (let i = 0; i < 1400; i++) {
        s.scan(10);
        partial ||= s.ProdOccupied[0] === 2 && s.ProdPhase[0] === 0;
        concurrent ||= s.ProdPhase[0] === 30 && s.ProdPhase[1] === 30;
        const owners = s.ProdOwner.filter(Boolean);
        assert.equal(new Set(owners).size, owners.length);
    }
    assert(partial);
    assert(concurrent);
    assert.equal(s.ProdPhase[1], 50);
    assert.equal(s.ProdBags, 0);
    assert.deepEqual(s.ProdOwner.slice(12, 15), [8, 1, 6]);
    const feedback = s.ProdFeedback.split(",").map(Number);
    assert.equal(feedback.length, 24);
    assert.deepEqual(feedback.slice(21, 24), [8, 1, 6]);
    s.IVDownstreamBusy = false;
    for (let i = 0; i < 5400 && s.ProdBatches < 10; i++) s.scan(10);
    assert.equal(s.ProdBatches, 10);
    assert.equal(s.ProdBags, 30);
});

test("PLC production Stop during transfer cancels phases and fresh Start rebuilds the queue", () => {
    const s = simulate();
    s.MainState = machineStates.MS_STOPPED;
    s.DemoModeRequest = 2;
    s.scan();
    s.start();
    for (let i = 0; i < 1200 && s.ProdPhase[0] !== 60; i++) s.scan(10);
    assert.equal(s.ProdPhase[0], 60);
    s.MainCommands.Stop = true;
    s.scan();
    s.scan();
    assert.equal(s.MainState, machineStates.MS_STOPPED);
    assert.deepEqual(s.ProdPhase, [0, 0]);
    assert.equal(s.ProdBags, 0);
    s.MainCommands.Start = true;
    s.scan();
    assert.equal(s.MainState, machineStates.MS_RUN);
    assert(s.ProdOwner.every(owner => owner === 0));
    for (let i = 0; i < 1400 && !s.ProdBatches; i++) s.scan(10);
    assert.equal(s.ProdBags, 3);
});

test("Production group fault during dispense blocks restart until Disable and Enable", () => {
    const s = simulate();
    s.MainState = machineStates.MS_STOPPED;
    s.DemoModeRequest = 2;
    s.scan();
    s.start();
    for (let i = 0; i < 1200 && s.ProdPhase[0] !== 30; i++) s.scan(10);
    assert.equal(s.ProdPhase[0], 30);
    s.System.GroupError = true;
    s.scan();
    s.scan();
    assert.equal(s.MainState, machineStates.MS_STOPPED);
    assert(s.RestartRequiresDisable);
    assert.deepEqual(s.ProdPhase, [0, 0]);
    s.System.GroupError = false;
    s.MainCommands.Start = true;
    s.scan(5000);
    assert.equal(s.MainState, machineStates.MS_STOPPED);
    assert.equal(s.ProdBags, 0);
    s.MainCommands.Disable = true;
    s.scan();
    s.scan();
    assert.equal(s.MainState, machineStates.MS_DISABLED);
    s.MainCommands.Enable = true;
    s.scan();
    s.scan();
    assert.equal(s.MainState, machineStates.MS_ENABLED);
    s.start();
    for (let i = 0; i < 1400 && !s.ProdBatches; i++) s.scan(10);
    assert.equal(s.ProdBags, 3);
});

test("Production load confirms its assigned mover even when Station.MoverInPosition is false", () => {
    const s = simulate();
    s.MainState = machineStates.MS_STOPPED;
    s.DemoModeRequest = 2;
    s.scan();
    s.start();
    s.scan();
    const id = s.ProdOwner[5];
    assert(id > 0);
    s.Station[5].MoverInPosition = false;
    s.Mover[id].TrackInfo.TrackPosition = 160;
    s.Mover[id].AxisReference.NcToPlc.SetVelo = 1.1;
    assert.equal(s.ProductionArrived(5), false);
    s.Mover[id].AxisReference.NcToPlc.SetVelo = 0;
    s.Mover[id].AxisReference.Status.NotMoving = false;
    assert.equal(s.ProductionArrived(5), false);
    s.Mover[id].AxisReference.Status.NotMoving = true;
    assert.equal(s.ProductionArrived(5), true);
    for (let sample = 0; sample <= 25; sample++) {
        s.Mover[id].AxisReference.NcToPlc.ActVelo = sample % 2 ? 1.5 : -0.2;
        s.ProductionScan();
        s.clock += 10;
    }
    assert.equal(s.ProdProduct[id], 1);
});
