export const track = Object.freeze({
    trackLength: 3000, curveLength: 500, moverCount: 8, moverLength: 70,
    direction: -1, positionOffset: 2500, smoothing: 75, fencing: false, housingVisible: false,
    fillers: [
        { name: "Nitrogen", kind: "n2", positions: [890, 770, 650] },
        { name: "Liquid", kind: "liquid", positions: [1890, 1770, 1650] }
    ],
    infeeds: [{ name: "Loading", position: 160, placeOffset: 0, delta: false }],
    discharge: { positions: [2010] }
});

export const channel = "xts-live-production";
export const staleAfter = 1900;
const clamp = x => Math.max(0, Math.min(1, x));
const wrap = position => ((position % track.trackLength) + track.trackLength) % track.trackLength;

export function interpolatePosition(from, to, progress) {
    const half = track.trackLength / 2;
    const delta = wrap(to - from + half) - half;
    return wrap(from + delta * clamp(progress));
}

export function stationPose(phase, elapsed, duration) {
    const progress = duration > 0 ? clamp(elapsed / duration) : 0;
    switch (phase) {
        case 20: return { stroke: progress, dispensing: false, progress };
        case 30: return { stroke: 1, dispensing: true, progress };
        case 40: return { stroke: 1 - progress, dispensing: false, progress };
        default: return { stroke: 0, dispensing: false, progress };
    }
}

export function mountLiveProduction(createView, stroke) {
    const host = document.getElementById("iv-preview-scene");
    const info = document.getElementById("iv-preview-status");
    if (!host || !info) return;
    let view;
    try {
        view = createView(host, track);
    } catch (error) {
        host.classList.add("unavailable");
        info.textContent = "Live 3D unavailable. Check WebGL support on the panel.";
        console.warn("Live Production:", error);
        return;
    }

    const parentOrigin = new URL(location.href).origin;
    const cameras = {
        entire: [[450, 3150, -2250], [100, 90, 50]],
        nitrogen: [[760, 1050, -970], [270, 90, -160]],
        liquid: [[740, 1050, 965], [230, 90, 160]],
        handling: [[-1000, 1700, 540], [-220, 25, 0]]
    };
    const overlay = host.querySelector?.(".xts3d-status")?.parentElement;
    if (overlay) {
        overlay.children[0].textContent = "XTS Demo Room";
        overlay.children[1].textContent = "3,000 mm track · 8 movers";
    }
    let last = -Infinity;
    let wasFresh = false;
    let running = false;
    let sample;
    let lastFrame = -Infinity;
    let displayPositions = [];
    let fromPositions = [];
    let interval = 350;
    const previousProducts = Array(track.moverCount).fill(undefined);
    const loadStarted = Array(track.moverCount).fill(undefined);
    for (const mover of view.movers) mover.group.visible = false;

    // Clone only the dyeable bag film materials. The reference owns their disposal.
    const film = view.movers.map(mover => {
        const parts = [];
        for (const kind of ["empty", "full"]) mover.bags?.[kind].traverse(mesh => {
            if (!mesh.isMesh || mesh.material !== view.materials[kind === "empty" ? "filmEmpty" : "filmFull"]) return;
            mesh.material = mesh.material.clone();
            parts.push({ kind, material: mesh.material, color: mesh.material.color.clone(), opacity: mesh.material.opacity });
        });
        return parts;
    });

    function camera(name) {
        if (!Object.hasOwn(cameras, name)) return;
        const [position, target] = cameras[name];
        view._userMovedCamera = true;
        view.camera.position.set(...position);
        view.controls.target.set(...target);
        view.controls.update();
    }

    function render(now) {
        if (now - lastFrame < 32) return;
        lastFrame = now;
        const fresh = sample && now - last < staleAfter;
        if (!fresh && wasFresh) {
            view.setConnected(false, "PLC feedback stale");
            info.textContent = "PLC feedback stale · last confirmed positions";
            host.classList.add("unavailable");
            for (let i = 0; i < 2; i++) view.setFillerDispensing(i, false);
            // Freeze interpolation at the last displayed position.
            for (const mover of view.movers) mover.target = mover.shown;
        }
        wasFresh = Boolean(fresh);
        if (fresh) {
            const progress = (now - last) / interval;
            displayPositions = sample.positions.map((position, index) =>
                interpolatePosition(fromPositions[index], position, progress));
            displayPositions.forEach((position, index) => view.setMoverPosition(index, position));
        }
        for (let index = 0; index < loadStarted.length; index++) {
            if (loadStarted[index] === undefined) continue;
            const remaining = 1 - clamp((now - loadStarted[index]) / 260);
            view.movers[index].bags?.empty.position?.set(0, 55 * remaining, 35 * remaining);
            if (remaining === 0) loadStarted[index] = undefined;
        }
        view._animate(now);
    }

    function update(data) {
        if (data.positions.length !== track.moverCount || data.products.length !== track.moverCount) return;
        const reconnect = !wasFresh;
        const now = performance.now();
        interval = Math.max(160, Math.min(400, now - last));
        fromPositions = reconnect ? [...data.positions] : [...displayPositions];
        sample = data;
        last = now;
        running = data.running;
        view.setConnected(true, running ? "PLC production live" : "PLC production stopped");
        host.classList.remove("unavailable");
        data.positions.forEach((position, index) => {
            const mover = view.movers[index];
            mover.group.visible = true;
            if (reconnect) {
                view.setMoverPosition(index, position);
                mover.shown = mover.target;
                mover.partState = 0;
                mover.pendingRelease = null;
                previousProducts[index] = undefined;
            }
            const product = data.products[index];
            const part = product === 0 ? 0 : product < 3 ? 1 : 2;
            if (previousProducts[index] !== product) {
                // A confirmed discharge can arrive after the mover has already left the slot.
                const discharged = previousProducts[index] === 4 && product === 0;
                if (discharged && view.dischargeSlots?.length) {
                    mover.partState = 0; // Skip the renderer's position-based release heuristic.
                    mover.pendingRelease = { kind: "full", slot: view.dischargeSlots[0], age: Infinity };
                    view._updatePendingRelease(mover, 0);
                }
                view.setMoverPartState(index, part);
                loadStarted[index] = previousProducts[index] === 0 && product === 1 ? last : undefined;
                const lift = loadStarted[index] === undefined ? 0 : 1;
                mover.bags?.empty.position?.set(0, 55 * lift, 35 * lift);
                previousProducts[index] = product;
            }
            const filling = running && data.stages[1].phase === 30 && data.stages[1].owners.includes(index + 1) && product === 2;
            const progress = filling ? stationPose(30, data.stages[1].elapsed, data.stages[1].duration).progress : 0;
            if (mover.bags && product === 2) mover.bags.full.visible = filling && progress > 0;
            for (const entry of film[index]) {
                entry.material.color.copy(entry.color);
                if (entry.kind === "empty" && product === 2) entry.material.color.setHex(0x8cbdf2);
                entry.material.opacity = entry.opacity * (filling ? entry.kind === "full" ? progress : 1 - progress : 1);
            }
        });
        if (reconnect) displayPositions = [...data.positions];
        data.stages.forEach((stage, index) => {
            const pose = stationPose(running ? stage.phase : 0, stage.elapsed, stage.duration);
            view.setFillerStroke(index, pose.stroke * stroke);
            view.setFillerDispensing(index, pose.dispensing);
        });
        wasFresh = true;
    }

    function onMessage(event) {
        if (event.source !== window.parent || event.origin !== parentOrigin || event.data?.channel !== channel) return;
        if (event.data.camera) camera(event.data.camera);
        if (event.data.sample) update(event.data.sample);
    }

    camera("entire");
    host.classList.add("unavailable");
    info.textContent = "Waiting for synchronized PLC feedback";
    // Switch off the renderer's position-based preview animation immediately.
    for (let i = 0; i < 2; i++) {
        view.setFillerStroke(i, 0);
        view.setFillerDispensing(i, false);
    }
    if (view.renderer.shadowMap) view.renderer.shadowMap.enabled = false;
    view.renderer.setPixelRatio(Math.min(0.8, window.devicePixelRatio || 1));
    view.renderer.setAnimationLoop(render);
    window.addEventListener("message", onMessage);
    window.addEventListener("pagehide", () => {
        window.removeEventListener("message", onMessage);
        view.dispose();
    }, { once: true });
}
