const channel = "xts-iv-line-preview";
const moverCount = 12;

export function batchStatus(sim) {
    const { liquid, n2 } = sim;
    if (liquid.phase === "process") return "Liquid station · filling four carriers";
    if (liquid.movers.length && liquid.phase === "collect") return "Liquid station · transferring batch from nitrogen";
    if (n2.phase === "done") return "Nitrogen station · batch ready for liquid";
    if (n2.phase === "process") return "Nitrogen station · processing four carriers";
    return "Nitrogen station · collecting " + n2.movers.length + " of 4 carriers";
}

export function mountPreview(createView, createSim, filling) {
    const host = document.getElementById("iv-preview-scene");
    const info = document.getElementById("iv-preview-status");
    if (!host || !info) return;
    const parent = window.parent;
    const parentOrigin = new URL(location.href).origin;
    let view;
    let sim;
    let playing = false;
    let last;
    let shownState = [];

    function report(status, error = false) {
        info.textContent = status;
        if (parent !== window) parent.postMessage({ channel, status, playing, error }, parentOrigin);
    }

    function draw() {
        view.renderer.render(view.scene, view.camera);
    }

    function updateScene() {
        sim.movers.forEach((mover, index) => {
            view.setMoverPosition(index, mover.pos);
            if (shownState[index] !== mover.partState) {
                view.setMoverPartState(index, mover.partState);
                shownState[index] = mover.partState;
            }
        });
        [sim.n2, sim.liquid].forEach((station, index) => {
            view.setFillerStroke(index, station.z * filling.stroke);
            view.setFillerDispensing(index, station.dispensing);
        });
    }

    let lastStatus;
    function updateStatus(force = false) {
        const status = batchStatus(sim);
        if (force || status !== lastStatus) report(status);
        lastStatus = status;
    }

    function frame(now) {
        if (!playing) return;
        const dt = last === undefined ? 0 : Math.min((now - last) / 1000, 0.1);
        last = now;
        for (let t = 0; t < dt; t += 0.001) sim.step(Math.min(0.001, dt - t));
        updateScene();
        view._animate(now);
        updateStatus();
    }

    function play(on) {
        if (!view) return;
        if (playing === on) return;
        playing = on;
        last = undefined;
        view._timer.reset();
        view.renderer.setAnimationLoop(on ? frame : null);
        updateStatus(true);
    }

    function reset() {
        playing = false;
        if (view) {
            view.dispose();
            view.renderer.forceContextLoss?.();
        }
        view = null;
        sim = createSim(moverCount);
        last = undefined;
        shownState = [];
        view = createView(host);
        view.renderer.setAnimationLoop(null);
        view.setConnected(true, "Standalone simulation");
        view._userMovedCamera = true;
        // Preserve the reference preview's rear-side camera preset for the filling straight.
        view.camera.position.set(900, 900, -2800);
        view.controls.target.set(350, 50, -350);
        view.controls.update();
        updateScene();
        view._timer.reset();
        view._animate(performance.now());
        view.controls.addEventListener("change", () => { if (!playing) draw(); });
        updateStatus(true);
    }

    function showUnavailable(error) {
        view?.dispose();
        view = null;
        playing = false;
        host.classList.add("unavailable");
        report("3D simulation unavailable. Check WebGL support on this browser.", true);
        console.warn("IV Line Simulation:", error.message);
    }

    try {
        reset();
        new ResizeObserver(() => {
            if (view && !playing) requestAnimationFrame(() => { if (view && !playing) draw(); });
        }).observe(host);
        window.addEventListener("message", event => {
            if (!view || event.source !== parent || event.origin !== parentOrigin || event.data?.channel !== channel) return;
            switch (event.data.command) {
                case "play": play(true); break;
                case "pause": play(false); break;
                case "reset":
                    try { reset(); } catch (error) { showUnavailable(error); }
                    break;
                case "fit": view._fitCamera(); draw(); break;
            }
        });
        document.addEventListener("visibilitychange", () => { if (document.hidden) play(false); });
    } catch (error) {
        showUnavailable(error);
    }
}
