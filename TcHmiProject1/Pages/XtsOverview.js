/* global TcHmi */
(() => {
    "use strict";

    const prefix = "XtsOverview.";
    const stations = [4, 563, 810, 900, 990];
    const movers = Array.from({ length: 8 }, (_, index) => index + 1);
    const states = {
        0: "Disabled", 10: "Initializing", 20: "Enabled", 30: "Running",
        40: "Stopping", 50: "Stopped", 60: "Disabling", 70: "Error", 80: "Debug"
    };
    const commands = ["Enable", "Start", "Stop", "Disable"];
    const allowedStates = { Enable: [0], Start: [20, 50], Stop: [30], Disable: [10, 20, 30, 40, 50] };
    const feedbackStates = { Enable: [10, 20], Start: [30], Stop: [40, 50], Disable: [60, 0] };
    const demoModes = { 0: "Classic Demo", 1: "IV Bag Demo", 2: "IV Bag Production Demo" };
    const ivSteps = { 0: "Collecting", 10: "Docking", 20: "Dispensing", 30: "Retracting nozzles", 40: "Fill complete", 50: "Releasing batch" };
    const prodPhases = { 0: "Collecting", 5: "Receiving batch", 10: "Settling", 20: "Docking",
        30: "Dispensing", 40: "Retracting", 50: "Process complete", 60: "Transferring" };
    const productStates = ["Empty", "Bag loaded", "Nitrogen processed", "Liquid filled", "Ready for discharge"];
    const batchControls = {
        "demo-mode": "XtsBatchMode", batch: "XtsBatchOccupied",
        sequence: "XtsBatchWaiting", "iv-process": "XtsBatchProcess"
    };
    const point = (name, type) => [prefix + name, type];
    const points = [
        point("MachineState", "number"),
        point("RestartRequiresDisable", "boolean"),
        point("DisablePending", "boolean"),
        point("GroupErrorStop", "boolean"),
        point("SystemError", "boolean"),
        point("SystemErrorId", "number"),
        point("SystemErrorOrigin", "string"),
        point("DemoMode", "number"),
        point("DemoModeRequest", "number"),
        point("IVStep", "number"),
        point("IVBatchOccupied", "number"),
        point("IVDownstreamBusy", "boolean"),
        point("IVCompletedBatches", "number"),
        point("ProdFeedback", "string"),
        ...commands.map(name => point(name, "boolean")),
        ...stations.map((_, index) => point("Station" + index, "boolean")),
        ...movers.flatMap(id => [
            point("MoverTrackPosition" + id, "number"),
            point("MoverActualVelocity" + id, "number"),
            point("MoverFault" + id, "boolean"),
            point("MoverFaultCode" + id, "number")
        ])
    ];
    const readOptions = { parallel: true, timeout: 2200 };
    const maxDataAge = 1800;
    let session;

    function field(current, name, value, tone) {
        const element = current.root.querySelector('[data-field="' + name + '"]');
        if (!element) {
            if (current.live && batchControls[name]) TcHmi.Controls.get(batchControls[name])?.setText(value);
            return;
        }
        if (element.textContent !== value) element.textContent = value;
        if (tone) element.dataset.tone = tone;
    }

    function cell(current, key, index, text) {
        const element = current.root.querySelector('[data-' + key + '="' + index + '"]');
        if (!element) {
            if (current.live && key === "station" && index >= 2) {
                TcHmi.Controls.get("XtsBatchStation" + index)?.setText(
                    "Station " + index + " · " + stations[index] + " mm · " + text);
            }
            return;
        }
        if (element.textContent !== text) element.textContent = text;
    }

    function value(current, name) {
        return current.values.get(prefix + name);
    }

    function fresh(current) {
        return TcHmi.Server.isReady() && performance.now() - current.lastRead < maxDataAge;
    }

    function canSend(current, name) {
        if (!commands.includes(name) || !allowedStates[name].includes(value(current, "MachineState")) ||
            !fresh(current) || (current.pending && !(name === "Stop" && current.pending.kind === "demo")) ||
            typeof value(current, "RestartRequiresDisable") !== "boolean" ||
            typeof value(current, "DisablePending") !== "boolean" ||
            !commands.every(command => value(current, command) === false)) return false;
        if (name === "Disable") return value(current, "DisablePending") === false;
        if (name === "Enable") return true;
        if (name === "Stop") return value(current, "GroupErrorStop") === false;
        return value(current, "GroupErrorStop") === false &&
            value(current, "RestartRequiresDisable") === false && value(current, "DisablePending") === false;
    }

    function canSelectMode(current, mode) {
        return fresh(current) && !current.pending && [0, 50].includes(value(current, "MachineState")) &&
            value(current, "DemoModeRequest") === -1 && [0, 1, 2].includes(value(current, "DemoMode")) && (mode !== 2 || typeof value(current, "ProdFeedback") === "string") &&
            value(current, "DemoMode") !== mode;
    }

    function canToggleDownstream(current) {
        return fresh(current) && !current.pending && [1, 2].includes(value(current, "DemoMode")) &&
            typeof value(current, "IVDownstreamBusy") === "boolean";
    }

    function productionFrame(message) {
        document.getElementById("LiveProductionFrame")?.contentWindow?.postMessage({
            channel: "xts-live-production", ...message
        }, "*");
    }

    function renderProductionScene(current, mode, machineState, data) {
        if (!current.live) return;
        if (mode !== undefined && (mode === 2) !== current.productionScene) {
            current.productionScene = mode === 2;
            TcHmi.Controls.get("XtsTrackRegion")?.setTargetContent?.(current.productionScene ?
                "Pages/LiveProduction.content" : "Pages/XtsTrack.content");
        }
        field(current, "view-title", current.productionScene ? "Live Production" : "Live Demo");
        if (mode !== 2 || !data || data.length !== 24 ||
            !movers.every(id => Number.isFinite(value(current, "MoverTrackPosition" + id))) ||
            !Number.isFinite(machineState) || current.sentProductionAt === current.lastRead) return;
        if (!document.getElementById("LiveProductionFrame")?.contentWindow) return;
        current.sentProductionAt = current.lastRead;
        productionFrame({ sample: {
            running: machineState === 30,
            positions: movers.map(id => value(current, "MoverTrackPosition" + id)),
            products: data.slice(6, 14),
            stages: [0, 1].map(index => ({
                phase: data[index], elapsed: data[14 + index * 2], duration: data[15 + index * 2],
                owners: data.slice(18 + index * 3, 21 + index * 3)
            }))
        } });
    }

    function render(current) {
        const connected = fresh(current);
        if (!connected) current.values.clear();
        const full = connected && current.values.size === points.length;
        field(current, "connection", full ? "PLC data live" :
            connected ? "PLC data incomplete" : "PLC data unavailable",
            full ? "good" : "warning");
        const diagnostics = current.root.querySelector('[data-field="data-diagnostics"]');
        if (diagnostics) diagnostics.hidden = !connected || full;
        field(current, "data-summary", current.values.size + " of " + points.length + " PLC values received");
        field(current, "data-detail", current.readIssues.join("  /  "));

        const machineState = value(current, "MachineState");
        field(current, "state", machineState === undefined ? "Machine state unavailable" :
            states[machineState] || "Machine state " + machineState);

        const groupFault = value(current, "GroupErrorStop");
        const systemFault = value(current, "SystemError");
        const moverFaults = movers.filter(id => value(current, "MoverFault" + id) === true);
        const faultDetails = [];
        if (groupFault) faultDetails.push("Collision avoidance group is in ErrorStop.");
        if (systemFault) {
            const origin = value(current, "SystemErrorOrigin");
            const code = value(current, "SystemErrorId");
            faultDetails.push("XTS system error" + (code ? " " + code : "") +
                (origin ? " at " + origin : "") + ".");
        }
        for (const id of moverFaults) {
            const code = value(current, "MoverFaultCode" + id);
            faultDetails.push("Mover " + id + (code ? " fault " + code : " fault") + ".");
        }
        if (machineState === 70) faultDetails.push("PLC sequence is in Error.");
        const faultKnown = groupFault !== undefined && systemFault !== undefined &&
            machineState !== undefined && movers.every(id => value(current, "MoverFault" + id) !== undefined);
        field(current, "fault", faultDetails.length ? "Active fault" :
            faultKnown ? "No active fault reported" : "Fault status unavailable",
            faultDetails.length ? "fault" : faultKnown ? "good" : "warning");
        field(current, "fault-detail", faultDetails.join(" "));

        const occupancy = stations.map((_, index) => value(current, "Station" + index));
        stations.forEach((position, index) => {
            const occupied = occupancy[index];
            const allPositionsKnown = movers.every(id => value(current, "MoverTrackPosition" + id) !== undefined);
            const candidates = occupied && allPositionsKnown ? movers.filter(id => {
                const actual = value(current, "MoverTrackPosition" + id);
                const delta = ((actual - position) % 3000 + 3000) % 3000;
                return Math.min(delta, 3000 - delta) < 1;
            }) : [];
            cell(current, "station", index, occupied === undefined ? "Unavailable" :
                !occupied ? "Empty" : candidates.length === 1 ? "In position · mover " + candidates[0] :
                "In position · ID unavailable");
        });
        const batch = occupancy.slice(2);
        const batchKnown = batch.every(flag => flag !== undefined);
        const filled = batch.filter(Boolean).length;
        field(current, "batch", batchKnown ? filled + " of 3 occupied" : "Occupancy unavailable");
        const mode = value(current, "DemoMode");
        field(current, "demo-mode", demoModes[mode] || "Mode unavailable");
        const ivStep = value(current, "IVStep");
        const ivOccupied = value(current, "IVBatchOccupied");
        const downstreamBusy = value(current, "IVDownstreamBusy");
        const ivCount = value(current, "IVCompletedBatches");
        field(current, "iv-process", mode !== 1 ? "" : (ivSteps[ivStep] || "Step unavailable") + " · " +
            (ivOccupied === undefined ? "Assignments unavailable" : ivOccupied + " of 3 assigned movers confirmed") +
            " · Completed batches: " + (ivCount ?? "—") + " · Downstream: " +
            (downstreamBusy === undefined ? "unavailable" : downstreamBusy ? "simulated busy" : "ready"));
        let waiting = "Waiting for PLC station data.";
        if (connected && machineState !== undefined && machineState !== 30) {
            waiting = "Station routing is inactive while the sequence is " +
                (states[machineState] || "in state " + machineState).toLowerCase() + ".";
        } else if (mode === 1 && machineState === 30) {
            if (ivStep === 0) {
                waiting = ivOccupied === 2 ? "Waiting for third carrier" : "Waiting for assigned movers to reach the batch positions.";
            } else if (ivStep === 40) {
                waiting = downstreamBusy === undefined ? "Fill complete · downstream status unavailable" :
                    downstreamBusy ? "Fill complete · waiting for downstream" : "Fill complete · downstream ready";
            } else {
                waiting = ivSteps[ivStep] || "IV process status unavailable";
            }
        } else if (mode === 0 && batchKnown && occupancy.slice(0, 2).every(flag => flag !== undefined)) {
            const activity = [];
            if (occupancy[0]) activity.push("Queue dwell");
            if (occupancy[1]) activity.push("Distribution dwell");
            if (filled === 3) activity.push("Batch full · departure dwell");
            else if (filled) activity.push("Batch awaiting " + (3 - filled) + " mover" + (filled === 2 ? "" : "s"));
            waiting = activity.length ? activity.join("  /  ") : "Awaiting station arrivals.";
        }
        const rawProduction = value(current, "ProdFeedback");
        const production = /^\d+(,\d+){13}((,\d+){10})?$/.test(rawProduction ?? "") ? rawProduction.split(",").map(Number) : undefined;
        renderProductionScene(current, mode, machineState, production);
        movers.forEach(id => cell(current, "mover-product", id, mode === 2 ?
            (productStates[production?.[id + 5]] ?? "Unavailable") : "—"));
        if (mode === 2) {
            const progress = index => production?.length === 24 && production[15 + index * 2] > 0 &&
                [10, 20, 30, 40].includes(production[index]) ?
                " · " + Math.min(100, Math.floor(100 * production[14 + index * 2] / production[15 + index * 2])) + "%" : "";
            const summary = production ? [
                "Nitrogen · " + production[2] + "/3 · " + (prodPhases[production[0]] ?? "Unavailable") + progress(0),
                "Liquid · " + production[3] + "/3 · " +
                    (production[1] === 0 ? "Awaiting batch" : (prodPhases[production[1]] ?? "Unavailable")) + progress(1),
                production[4] + " batches · " + production[5] + " bags"
            ] : ["Nitrogen unavailable", "Liquid unavailable", "Counts unavailable"];
            ["XtsBatchStation2", "XtsBatchStation3", "XtsBatchStation4"].forEach((id, index) =>
                TcHmi.Controls.get(id)?.setText(summary[index]));
            field(current, "batch", "Three-up production");
            field(current, "iv-process", downstreamBusy ? "Downstream hold active" : "Downstream ready");
            if (machineState === 30) {
                waiting = !production ? "Waiting for production feedback" :
                    production[1] === 50 && downstreamBusy ? "Liquid complete · downstream held" :
                    production[1] === 50 ? "Liquid complete · discharging or waiting for return capacity" :
                    production[0] === 50 ? "Nitrogen complete · waiting for liquid slots" :
                    production[0] === 60 ? "Transferring batch to liquid" :
                    production[0] === 0 && production[2] < 3 ? "Nitrogen · waiting for three carriers" :
                    "Production cycle active";
            }
        }
        field(current, "sequence", waiting);
        if (current.live) {
            const waitingPanel = document.getElementById("XtsBatchWaiting");
            if (waitingPanel) waitingPanel.dataset.wait =
                mode === 1 && machineState === 30 && ivStep === 40 && downstreamBusy === true ? "downstream" :
                    mode === 1 && machineState === 30 && ivStep === 0 ? "collecting" : "";
        }

        for (const id of movers) {
            const position = value(current, "MoverTrackPosition" + id);
            const velocity = value(current, "MoverActualVelocity" + id);
            const error = value(current, "MoverFault" + id);
            const code = value(current, "MoverFaultCode" + id);
            cell(current, "mover-position", id, position === undefined ? "—" : position.toFixed(1));
            cell(current, "mover-velocity", id, velocity === undefined ? "—" : velocity.toFixed(1));
            cell(current, "mover-status", id, error ? "Fault" + (code ? " " + code : "") :
                error === undefined || velocity === undefined ? "Unavailable" :
                Math.abs(velocity) < 0.05 ? "Stationary" : "Moving");
        }
        field(current, "commands", commands.map(name => {
            const signal = value(current, name);
            return name + " " + (signal === undefined ? "—" : signal ? "on" : "off");
        }).join("  /  "));
        field(current, "command-mode", !connected ? "Commands unavailable while PLC data is unavailable." :
            value(current, "RestartRequiresDisable") === undefined || value(current, "DisablePending") === undefined ?
                "Commands require the revised PLC command interface." :
                value(current, "DisablePending") ? "Disable pending." :
                value(current, "RestartRequiresDisable") && machineState !== 0 ? "Disable and re-enable before restarting." :
                "Commands are available according to machine state.");
        for (const name of commands) {
            TcHmi.Controls.get("XtsCommand" + name)?.setIsEnabled(canSend(current, name));
        }
        TcHmi.Controls.get("XtsDemoClassic")?.setIsEnabled(canSelectMode(current, 0));
        TcHmi.Controls.get("XtsDemoIV")?.setIsEnabled(canSelectMode(current, 1));
        TcHmi.Controls.get("XtsDemoProduction")?.setIsEnabled(canSelectMode(current, 2));
        const hold = TcHmi.Controls.get("XtsDemoHold");
        hold?.setText(downstreamBusy ? "Clear downstream busy" : "Simulate downstream busy");
        hold?.setIsEnabled(canToggleDownstream(current));
    }

    function poll(current) {
        render(current);
        if (current.readPending || !TcHmi.Server.isReady()) return;

        current.readPending = true;
        const sentAt = performance.now();
        const request = TcHmi.Server.readSymbolEx(points.map(([name]) => name), readOptions, result => {
            if (session !== current) return;
            current.readPending = false;
            const response = result.response;
            const values = new Map();
            const readIssues = [];
            if (result.error === TcHmi.Errors.NONE && !response?.error &&
                performance.now() - sentAt < maxDataAge) {
                const returned = new Map((response?.commands || []).map(command => [command.symbol, command]));
                for (const [name, type] of points) {
                    const command = returned.get(name);
                    const sample = command?.readValue;
                    if (!command?.error && typeof sample === type &&
                        (type !== "number" || Number.isFinite(sample))) {
                        values.set(name, sample);
                    } else {
                        const detail = command?.error?.message ||
                            (command?.error?.code ? "error " + command.error.code :
                                command && sample != null ? "expected " + type + ", received " + typeof sample :
                                    "no value returned");
                        readIssues.push(name + " (" + detail + ")");
                    }
                }
            }
            current.values = values;
            current.readIssues = readIssues;
            current.lastRead = values.size ? sentAt : -Infinity;
            const requestState = current.pending;
            const confirmation = requestState?.acknowledged !== undefined && sentAt >= requestState.acknowledged ?
                requestState.confirm(current) : undefined;
            if (confirmation) {
                clearTimeout(requestState.timer);
                current.pending = null;
                field(current, "command-note", confirmation);
            }
            render(current);
        });
        if (request === null) {
            current.readPending = false;
            current.lastRead = -Infinity;
            render(current);
        }
    }

    function detach(page) {
        if (!session || (page && session.page !== page)) return;
        clearInterval(session.timer);
        clearTimeout(session.pending?.timer);
        session = undefined;
    }

    function attach(page) {
        detach();
        const root = document.getElementById(page);
        if (!root) return;
        const current = {
            page, root, live: page === "StartPage",
            values: new Map(), readIssues: [], lastRead: -Infinity, readPending: false, pending: null
        };
        current.productionScene = false;
        session = current;
        current.timer = setInterval(() => poll(current), 350);
        poll(current);
    }

    function send(name) {
        const current = session;
        if (!current?.live) return;
        if (!canSend(current, name)) {
            field(current, "command-note", name + " is unavailable in the current machine state or data connection.");
            return;
        }
        submit(current, "machine", name, name, true, sample => {
            const state = value(sample, "MachineState");
            if (feedbackStates[name].includes(state)) {
                return name + " confirmed. PLC reports " + states[state].toLowerCase() + ".";
            }
        });
    }

    function selectMode(mode) {
        const current = session;
        if (!current?.live || !canSelectMode(current, mode)) return;
        submit(current, "demo", demoModes[mode], "DemoModeRequest", mode, sample =>
            value(sample, "DemoMode") === mode && value(sample, "DemoModeRequest") === -1 ?
                demoModes[mode] + " selected." : undefined);
    }

    function toggleDownstream() {
        const current = session;
        if (!current?.live || !canToggleDownstream(current)) return;
        const busy = !value(current, "IVDownstreamBusy");
        submit(current, "demo", "Downstream simulation", "IVDownstreamBusy", busy, sample =>
            value(sample, "IVDownstreamBusy") === busy ?
                (busy ? "Downstream busy simulation on." : "Downstream busy simulation off.") : undefined);
    }

    function submit(current, kind, name, symbolName, writeValue, confirm) {
        const symbol = prefix + symbolName;
        clearTimeout(current.pending?.timer);
        const pending = { kind, confirm };
        current.pending = pending;
        field(current, "command-note", "Sending " + name + " request.");
        render(current);

        function finish(text) {
            if (session !== current || current.pending !== pending) return;
            clearTimeout(pending.timer);
            current.pending = null;
            field(current, "command-note", text);
            render(current);
        }

        pending.timer = setTimeout(() => finish(name + " outcome unconfirmed. Check machine state."), 7000);
        const request = TcHmi.Server.writeSymbolEx(symbol, writeValue,
            { parallel: true, timeout: 1500 }, result => {
                if (session !== current || current.pending !== pending) return;
                const response = result.response;
                const index = result.responseCommandIndices?.[0];
                const command = index === undefined ?
                    response?.commands?.find(item => item.symbol === symbol) :
                    response?.commands?.[index];
                if (result.error !== TcHmi.Errors.NONE || response?.error ||
                    command?.symbol !== symbol || command.error) {
                    const error = command?.error || response?.error;
                    const reason = error?.message || (error?.code ?? result.error);
                    finish(name + " write unconfirmed" + (reason ? " (" + reason + ")" : "") + ". Check machine state.");
                    return;
                }
                pending.acknowledged = performance.now();
                field(current, "command-note", name + " written. Waiting for " +
                    (kind === "machine" ? "machine-state" : "PLC") + " feedback.");
            });
        if (request === null) finish(name + " request could not be sent.");
    }

    for (const page of ["StartPage", "XtsDiagnostics"]) {
        TcHmi.EventProvider.register(page + ".onAttached", () => attach(page));
        TcHmi.EventProvider.register(page + ".onDetached", () => detach(page));
    }
    for (const name of commands) {
        TcHmi.EventProvider.register("XtsCommand" + name + ".onPressed", () => send(name));
    }
    for (const camera of ["entire", "nitrogen", "liquid", "handling"]) {
        TcHmi.EventProvider.register("ProductionCamera_" + camera + ".onPressed", () => productionFrame({ camera }));
    }
    TcHmi.EventProvider.register("XtsDemoClassic.onPressed", () => selectMode(0));
    TcHmi.EventProvider.register("XtsDemoIV.onPressed", () => selectMode(1));
    TcHmi.EventProvider.register("XtsDemoProduction.onPressed", () => selectMode(2));
    TcHmi.EventProvider.register("XtsDemoHold.onPressed", toggleDownstream);
})();
