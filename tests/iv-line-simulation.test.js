const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const hmi = path.resolve(__dirname, "../TcHmiProject1");
const channel = "xts-iv-line-preview";

test("HMI loads once, pauses on leave, and only sends standalone preview messages", () => {
    const events = new Map();
    const sent = [];
    const targets = [];
    const status = {};
    let onMessage, sourceLoads = 0, enabled, visibility;
    const child = { postMessage(message) { sent.push(message.command); } };
    const frame = { contentWindow: child, set src(url) {
        assert.equal(url, "Imports/IVLineSimulation/index.html");
        sourceLoads++;
    } };
    const buttons = { setText() {}, setIsEnabled(value) { enabled = value; } };
    const controls = {
        IvSimulationShell: { setVisibility(value) { visibility = value; } },
        Region_Center: { setTargetContent(value) { targets.push(value); } }
    };
    vm.runInNewContext(fs.readFileSync(path.join(hmi, "Pages/IvLineSimulation.js"), "utf8"), {
        window: { addEventListener(name, handler) { assert.equal(name, "message"); onMessage = handler; } },
        document: { getElementById(id) { return id === "IvSimulationFrame" ? frame : status; } },
        TcHmi: {
            EventProvider: { register(name, handler) { assert(!events.has(name)); events.set(name, handler); } },
            Controls: { get(id) { return controls[id] ?? buttons; } }
        },
        setTimeout() {}, clearTimeout() {}
    });
    const fire = name => events.get(name)();
    const message = (data, source = child, origin = "null") => onMessage({
        data: { channel, status: "Batch", ...data }, source, origin
    });
    fire("IvSimulationShell.onAttached");
    assert.equal(sourceLoads, 0);
    fire("IvSimulationOpen.onPressed");
    assert.equal(targets.pop(), "Pages/IvLineSimulation.content");
    fire("IvLineSimulation.onAttached");
    assert.equal(visibility, "Visible");
    assert.equal(enabled, false);
    message({}, {});
    assert.equal(enabled, false);
    message({ error: true });
    assert.equal(enabled, false);
    message({});
    fire("IvSimulationPlay.onPressed");
    message({ playing: true });
    fire("IvSimulationPlay.onPressed");
    fire("IvSimulationFit.onPressed");
    fire("IvSimulationReset.onPressed");
    fire("IvSimulationBack.onPressed");
    assert.equal(targets.pop(), "Pages/StartPage.content");
    fire("IvLineSimulation.onDetached");
    assert.equal(visibility, "Collapsed");
    assert.equal(enabled, false);
    fire("IvLineSimulation.onAttached");
    assert.equal(sourceLoads, 1);
    assert.deepEqual(sent, ["play", "pause", "fit", "reset", "pause"]);
});


test("preview time freezes while paused, restarts without catch-up, and resets once", () => {
    const listeners = new Map();
    const reports = [];
    let loop, clock, views = 0, disposed = 0;
    const parent = { postMessage(message) { reports.push(message); } };
    const elements = { "iv-preview-scene": { classList: { add() {} } }, "iv-preview-status": {} };
    const window = { parent, addEventListener(name, callback) { listeners.set(name, callback); } };
    const source = fs.readFileSync(path.resolve(__dirname, "../scripts/iv-line-preview.mjs"), "utf8");
    const mount = vm.runInNewContext(source.replace(/^export /gm, "") + "\nmountPreview", {
        window, document: { getElementById: id => elements[id], addEventListener() {} },
        location: { href: "http://localhost/Imports/IVLineSimulation/index.html" },
        URL, performance, ResizeObserver: class { observe() {} }
    });
    const noop = () => {};
    const createView = () => {
        views++;
        return {
            renderer: { setAnimationLoop(callback) { loop = callback; }, render: noop },
            _timer: { reset: noop }, _animate: noop, _fitCamera: noop,
            dispose() { disposed++; loop = null; },
            camera: { position: { set: noop } },
            controls: { target: { set: noop }, update: noop, addEventListener: noop },
            setConnected: noop, setFillerStroke: noop, setFillerDispensing: noop
        };
    };
    mount(createView, count => {
        assert.equal(count, 12);
        clock = 0;
        return {
            movers: [], n2: { movers: [], phase: "collect" }, liquid: { movers: [], phase: "collect" },
            step(dt) { clock += dt; }
        };
    }, { stroke: 10 });
    const command = command => listeners.get("message")({
        data: { channel, command }, source: parent, origin: "http://localhost"
    });
    assert.equal(loop, null);
    command("play");
    loop(1000);
    loop(1020);
    assert(Math.abs(clock - 0.02) < 1e-9);
    command("pause");
    assert.equal(loop, null);
    command("play");
    loop(30000);
    assert(Math.abs(clock - 0.02) < 1e-9);
    loop(30020);
    assert(Math.abs(clock - 0.04) < 1e-9);
    command("reset");
    assert.equal(disposed, 1);
    assert.equal(views, 2);
    assert.equal(clock, 0);
    assert.equal(loop, null);
    assert.equal(reports.at(-1).playing, false);
});
