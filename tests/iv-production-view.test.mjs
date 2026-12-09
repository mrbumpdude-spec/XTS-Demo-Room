import assert from "node:assert/strict";
import { test } from "node:test";
import { channel, interpolatePosition, mountLiveProduction, stationPose, track, staleAfter } from "../scripts/iv-production-view.mjs";

test("production coordinates align with the reference scene's clockwise straights", () => {
    const scenePosition = plc => ((track.positionOffset - plc) + 3000) % 3000;
    assert.equal(scenePosition(0), 2500);
    assert.equal(scenePosition(1000), 1500);
    assert.equal(scenePosition(1500), 1000);
    assert.equal(scenePosition(2500), 0);
    assert.deepEqual(track.fillers[0].positions.map(scenePosition), [1610, 1730, 1850]);
    assert.deepEqual(track.fillers[1].positions.map(scenePosition), [610, 730, 850]);
    assert.equal(scenePosition(track.discharge.positions[0]), 490);
});

test("nozzle poses follow PLC timing and clamp at phase boundaries", () => {
    assert.deepEqual(stationPose(20, 250, 500), { stroke: 0.5, dispensing: false, progress: 0.5 });
    assert.deepEqual(stationPose(30, 1600, 1500), { stroke: 1, dispensing: true, progress: 1 });
    assert.deepEqual(stationPose(40, 250, 500), { stroke: 0.5, dispensing: false, progress: 0.5 });
    assert.equal(stationPose(50, 0, 0).dispensing, false);
});

test("position interpolation takes the short route across zero without extrapolating", () => {
    assert.equal(interpolatePosition(2999, 1, 0.5), 0);
    assert.equal(interpolatePosition(1, 2999, 0.5), 0);
    assert.equal(interpolatePosition(2999, 1, 2), 1);
});

test("sandbox consumes assigned feedback, freezes stale data, and disposes on each navigation", t => {
    const backup = { window: globalThis.window, document: globalThis.document, location: globalThis.location };
    t.after(() => Object.assign(globalThis, backup));
    const info = {};
    const classes = new Set();
    const host = { classList: { add: x => classes.add(x), remove: x => classes.delete(x) } };
    globalThis.document = { getElementById: id => id.endsWith("scene") ? host : info };
    globalThis.location = { href: "https://ipc/Imports/IVLiveProduction/index.html" };
    for (let visit = 0; visit < 2; visit++) {
        const events = new Map();
        const parent = {};
        globalThis.window = {
            parent,
            addEventListener: (name, fn) => events.set(name, fn),
            removeEventListener: name => events.delete(name)
        };
        let loop, disposed = 0;
        const mover = () => {
            const empty = { traverse() {}, lift: 0 };
            empty.position = { set(_x, lift) { empty.lift = lift; } };
            return { group: {}, shown: 0, target: 0, partState: 0, bags: { empty, full: { traverse() {} } } };
        };
        const calls = [];
        const view = {
            movers: Array.from({ length: 8 }, mover),
            renderer: { shadowMap: { enabled: true }, setPixelRatio(ratio) { this.pixelRatio = ratio; }, setAnimationLoop(fn) { loop = fn; } },
            dischargeSlots: [490],
            _updatePendingRelease(mover) { calls.push(["drop", mover.pendingRelease.slot]); mover.pendingRelease = null; },
            camera: { position: { set() {} } },
            controls: { target: { set() {} }, update() {} },
            setConnected() {}, _animate() {},
            setMoverPosition(i, pos) { this.movers[i].target = pos; },
            setMoverPartState(i, state) { this.movers[i].partState = state; calls.push([i, state]); },
            setFillerStroke() {}, setFillerDispensing(i, active) { calls.push(["dispense", i, active]); },
            dispose() { disposed++; loop = null; }
        };
        mountLiveProduction(() => view, 80);
        assert.equal(view.renderer.shadowMap.enabled, false);
        assert.equal(view.renderer.pixelRatio, 0.8);
        const stages = [{ phase: 30, owners: [1, 2, 3], elapsed: 500, duration: 1000 },
            { phase: 30, owners: [4, 5, 6], elapsed: 750, duration: 1500 }];
        const sample = { positions: [2999, 400, 530, 1700, 1800, 1900, 2100, 2800],
            products: [0, 1, 2, 2, 2, 2, 3, 4], running: true, stages };
        const message = (data, origin = "https://ipc") =>
            events.get("message")({ source: parent, origin, data: { channel, ...data } });
        message({ sample }, "https://other");
        assert.deepEqual(view.movers.map(m => m.partState), Array(8).fill(0));
        assert(view.movers.every(m => !m.group.visible));
        message({ sample });
        assert(view.movers.every(m => m.group.visible));
        assert.deepEqual(view.movers.map(m => m.partState), [0, 1, 1, 1, 1, 1, 2, 2]);
        assert.equal(view.movers[2].bags.full.visible, false);
        assert.equal(view.movers[3].bags.full.visible, true);
        sample.positions[0] = 1;
        sample.products[0] = 1;
        sample.products[7] = 0;
        message({ sample });
        assert.equal(view.movers[0].bags.empty.lift, 55);
        assert.deepEqual(calls.filter(call => call[0] === "drop"), [["drop", 490]]);
        loop(performance.now() + 82);
        assert(view.movers[0].target < 0.2 || view.movers[0].target > 2999.8);
        assert.equal(view.movers[0].shown, 2999); // reference renderer handles shortest modulo interpolation
        assert.deepEqual(calls.filter(call => call[0] === 7), [[7, 2], [7, 0]]);
        loop(performance.now() + staleAfter + 10);
        assert.match(info.textContent, /stale/);
        assert.equal(view.movers[0].target, 2999);
        assert.deepEqual(calls.slice(-2), [["dispense", 0, false], ["dispense", 1, false]]);
        message({ sample });
        assert.equal(view.movers[0].shown, 1);
        events.get("pagehide")();
        assert(!events.has("message"));
        assert.equal(disposed, 1);
        assert.equal(loop, null);
    }
});
