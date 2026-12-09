import { test } from "node:test";
import assert from "node:assert/strict";
import { createProductionModel, layout, Product } from "../scripts/iv-production-model.mjs";

const fifo = [8, 1, 6, 2, 7, 4, 5, 3];
const tick = model => { model.step(); return model.snapshot(); };
function until(model, predicate, limit = 8000) {
    for (let i = 0; i < limit; i++) {
        const state = tick(model);
        const destinations = state.movers.map(mover => mover.position).filter(position => position !== null);
        assert.equal(new Set(destinations).size, destinations.length);
        if (predicate(state)) return state;
    }
    assert.fail("Sequence did not reach the expected state");
}

test("proposed positions have 120 mm minimum pitch and stops remain on straights", () => {
    const positions = Object.values(layout).flat().sort((a, b) => a - b);
    for (const [i, position] of positions.entries()) {
        assert(position > 0 && position < 2500 && (position < 1000 || position > 1500));
        assert((positions[(i + 1) % positions.length] - position + 3000) % 3000 >= 120);
    }
});

test("incomplete batch waits, identity stays ordered, and both stations process concurrently", () => {
    const model = createProductionModel();
    model.restart(fifo);
    const first = until(model, state => state.stations.nitrogen.ids.length === 1);
    assert.equal(first.stations.nitrogen.phase, "Collecting");
    const transfer = until(model, state => state.stations.liquid.phase === "Receiving");
    assert.deepEqual(transfer.stations.liquid.ids, fifo.slice(0, 3));
    for (const id of transfer.stations.liquid.ids) {
        assert.equal(transfer.movers.find(mover => mover.id === id).state, Product.Nitrogen);
    }
    until(model, state => state.stations.liquid.phase === "Dispensing" &&
        state.stations.nitrogen.phase === "Dispensing");
    const repeated = until(model, state => state.batches === 12);
    assert.equal(repeated.bags, 36);
});

test("downstream hold fills both stations, then clears without loss or double count", () => {
    const model = createProductionModel();
    model.setDownstreamHold(true);
    model.restart(fifo);
    const held = until(model, state => state.stations.nitrogen.phase === "Waiting for liquid" &&
        state.stations.liquid.phase === "Waiting for discharge");
    for (let i = 0; i < 3000; i++) model.step();
    assert.equal(model.snapshot().bags, 0);
    assert.deepEqual(model.snapshot().stations, held.stations);
    model.setDownstreamHold(false);
    assert.equal(until(model, state => state.batches === 6).bags, 18);
});

test("interrupted transfer freezes and requires identity reconciliation before restart", () => {
    const model = createProductionModel();
    model.restart(fifo);
    until(model, state => state.stations.liquid.phase === "Receiving");
    model.stop();
    const stopped = model.snapshot();
    model.setDownstreamHold(false);
    model.step(30000);
    assert.deepEqual(model.snapshot(), stopped);
    assert.throws(() => model.restart([1, 2, 3]), /Reconcile/);
    model.restart([...fifo].reverse());
    assert.equal(model.snapshot().stations.liquid.phase, "Idle");
    assert.equal(until(model, state => state.batches === 1).bags, 3);
});

test("fault blocks a fresh start until disable and enable recovery", () => {
    const model = createProductionModel();
    model.restart(fifo);
    until(model, state => state.stations.nitrogen.phase === "Dispensing");
    model.fault();
    model.step(5000);
    assert.equal(model.snapshot().bags, 0);
    assert.throws(() => model.restart(fifo), /healthy/);
    model.disableEnable();
    model.restart(fifo);
    assert.equal(until(model, state => state.batches === 1).bags, 3);
});
