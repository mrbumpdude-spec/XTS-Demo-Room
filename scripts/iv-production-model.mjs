// Offline sequence model. This file has no PLC, ADS, or motion interface.
export const layout = Object.freeze({
    load: 160,
    queue: Object.freeze([520, 400, 280]),
    nitrogen: Object.freeze([890, 770, 650]),
    liquid: Object.freeze([1890, 1770, 1650]),
    discharge: 2010,
    return: Object.freeze([2380, 2260, 2140])
});
export const timings = Object.freeze({
    load: 250, settle: 50, dock: 500, nitrogen: 1000, liquid: 1500,
    retract: 500, discharge: 300, modeledTravel: 100
});
export const Product = Object.freeze({
    Empty: "Empty", Loaded: "Bag loaded", Nitrogen: "Nitrogen processed",
    Filled: "Liquid filled", Discharge: "Ready for discharge"
});

export function createProductionModel() {
    const participants = Array.from({ length: 8 }, (_, i) => i + 1);
    let available = [];
    let movers = new Map();
    let stations = {};
    let dischargeBatch = [];
    let running = false;
    let faulted = false;
    let blocked = false;
    let bags = 0;
    let batches = 0;
    let clock = 0;

    function arrive(mover, position, state) {
        if ([...movers.values()].some(other => other !== mover && other.position === position)) {
            throw new Error("Destination already owned: " + position);
        }
        Object.assign(mover, { position, state, readyAt: clock + timings.modeledTravel });
    }

    function restart(idsInPhysicalFifoOrder) {
        if (running || faulted) throw new Error("Restart requires a stopped, healthy machine");
        if (idsInPhysicalFifoOrder.length !== participants.length ||
            new Set(idsInPhysicalFifoOrder).size !== participants.length ||
            idsInPhysicalFifoOrder.some(id => !participants.includes(id))) {
            throw new Error("Reconcile all eight mover identities before starting");
        }
        available = [...idsInPhysicalFifoOrder];
        movers = new Map(participants.map(id => [id, { id, position: null, state: Product.Empty, readyAt: 0 }]));
        stations = { nitrogen: { ids: [], phase: "Collecting" }, liquid: { ids: [], phase: "Idle" } };
        dischargeBatch = [];
        running = true;
    }

    const occupant = position => [...movers.values()].find(mover => mover.position === position);
    const nextFifoSlot = positions => positions[positions.findLastIndex(position => occupant(position)) + 1];
    const confirmed = ids => ids.length === 3 && ids.every(id => movers.get(id).readyAt <= clock);

    function progress(name) {
        const station = stations[name];
        if (["Collecting", "Receiving"].includes(station.phase) && confirmed(station.ids)) {
            station.phase = "Settling";
            station.until = clock + timings.settle;
        } else if (clock >= station.until) {
            switch (station.phase) {
                case "Settling": station.phase = "Docking"; station.until += timings.dock; break;
                case "Docking": station.phase = "Dispensing"; station.until += timings[name]; break;
                case "Dispensing":
                    station.ids.forEach(id => { movers.get(id).state = name === "nitrogen" ? Product.Nitrogen : Product.Filled; });
                    station.phase = "Retracting";
                    station.until += timings.retract;
                    break;
                case "Retracting":
                    station.phase = name === "liquid" ? "Waiting for discharge" : "Waiting for liquid";
                    break;
            }
        }
    }

    function drain() {
        const current = occupant(layout.discharge);
        const freeReturn = nextFifoSlot(layout.return);
        if (current && current.readyAt + timings.discharge <= clock && freeReturn !== undefined) {
            arrive(current, freeReturn, Product.Empty);
            bags++;
            if (dischargeBatch.length === 0) {
                batches++;
                stations.liquid = { ids: [], phase: "Idle" };
            }
        }
        if (occupant(layout.discharge) || blocked || nextFifoSlot(layout.return) === undefined) return;
        const liquid = stations.liquid;
        if (liquid.phase === "Waiting for discharge") {
            dischargeBatch = [...liquid.ids];
            liquid.phase = "Discharging";
        }
        if (dischargeBatch.length) {
            const mover = movers.get(dischargeBatch.shift());
            arrive(mover, layout.discharge, Product.Discharge);
        }
    }

    function feed() {
        const nitrogen = stations.nitrogen;
        const staged = layout.queue.map(occupant).find(Boolean);
        if (nitrogen.phase === "Collecting" && nitrogen.ids.length < 3 && staged && staged.readyAt <= clock) {
            arrive(staged, layout.nitrogen[nitrogen.ids.length], Product.Loaded);
            nitrogen.ids.push(staged.id);
        }
        // Keep staged movers in FIFO order if an opening appears downstream.
        for (let i = 1; i < layout.queue.length; i++) {
            const mover = occupant(layout.queue[i]);
            if (mover && mover.readyAt <= clock && !occupant(layout.queue[i - 1])) {
                arrive(mover, layout.queue[i - 1], Product.Loaded);
            }
        }
        const loading = occupant(layout.load);
        const queueSlot = nextFifoSlot(layout.queue);
        if (loading && loading.readyAt + timings.load <= clock && queueSlot !== undefined) {
            arrive(loading, queueSlot, Product.Loaded);
        }
        if (!occupant(layout.load) && queueSlot !== undefined) {
            const returning = layout.return.map(occupant).find(Boolean);
            if (returning) {
                if (returning.readyAt <= clock) arrive(returning, layout.load, Product.Empty);
            } else if (available.length) {
                arrive(movers.get(available.shift()), layout.load, Product.Empty);
            }
        }
    }

    function step(ms = 10) {
        if (!running) return;
        clock += ms;
        drain();
        const nitrogen = stations.nitrogen;
        if (nitrogen.phase === "Waiting for liquid" && stations.liquid.phase === "Idle") {
            nitrogen.ids.forEach((id, i) => arrive(movers.get(id), layout.liquid[i], Product.Nitrogen));
            stations.liquid = { ids: [...nitrogen.ids], phase: "Receiving" };
            stations.nitrogen = { ids: [], phase: "Collecting" };
        }
        feed();
        progress("nitrogen");
        progress("liquid");
    }

    return {
        restart, step,
        stop() { running = false; },
        fault() { running = false; faulted = true; },
        disableEnable() { if (!running) faulted = false; },
        setDownstreamHold(value) { blocked = value; },
        snapshot() { return structuredClone({ running, faulted, blocked, clock, batches, bags, stations, movers: [...movers.values()] }); }
    };
}
