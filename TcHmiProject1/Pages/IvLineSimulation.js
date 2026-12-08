/* global TcHmi */
(() => {
    "use strict";

    const channel = "xts-iv-line-preview";
    const content = "Pages/IvLineSimulation.content";
    const asset = "Imports/IVLineSimulation/index.html";
    let active = false;
    let frame;
    let ready = false;
    let playing = false;
    let loadingTimer;

    function status(text) {
        const element = document.getElementById("IvSimulationStatus");
        if (element) element.textContent = text;
    }

    function refreshControls() {
        const toggle = TcHmi.Controls.get("IvSimulationPlay");
        toggle?.setText(playing ? "Pause" : "Play");
        toggle?.setIsEnabled(active && ready);
        TcHmi.Controls.get("IvSimulationReset")?.setIsEnabled(active && ready);
        TcHmi.Controls.get("IvSimulationFit")?.setIsEnabled(active && ready);
    }

    function send(command) {
        frame?.contentWindow?.postMessage({ channel, command }, "*");
    }

    function sync() {
        const panel = TcHmi.Controls.get("IvSimulationShell");
        if (!panel) return;
        panel.setVisibility(active ? "Visible" : "Collapsed");
        if (!active) {
            send("pause");
            playing = false;
        } else if (!frame) {
            frame = document.getElementById("IvSimulationFrame");
            if (frame) {
                frame.src = asset;
                loadingTimer = setTimeout(() => {
                    if (!ready) status("Scene unavailable. Build the local preview bundle and reload the HMI.");
                }, 12000);
            }
        }
        refreshControls();
    }

    window.addEventListener("message", event => {
        if (!frame || event.source !== frame.contentWindow || event.origin !== "null" ||
            event.data?.channel !== channel || typeof event.data.status !== "string") return;
        clearTimeout(loadingTimer);
        ready = !event.data.error;
        playing = active && event.data.playing === true;
        if (!active && event.data.playing) send("pause");
        status(event.data.status);
        refreshControls();
    });

    TcHmi.EventProvider.register("IvSimulationShell.onAttached", sync);
    TcHmi.EventProvider.register("IvSimulationShell.onDestroyed", () => {
        clearTimeout(loadingTimer);
        send("pause");
        frame = undefined;
        ready = playing = false;
    });
    TcHmi.EventProvider.register("IvLineSimulation.onAttached", () => {
        active = true;
        sync();
    });
    TcHmi.EventProvider.register("IvLineSimulation.onDetached", () => {
        active = false;
        sync();
    });
    TcHmi.EventProvider.register("IvSimulationPlay.onPressed", () => {
        if (active && ready) send(playing ? "pause" : "play");
    });
    TcHmi.EventProvider.register("IvSimulationReset.onPressed", () => {
        if (active && ready) send("reset");
    });
    TcHmi.EventProvider.register("IvSimulationFit.onPressed", () => {
        if (active && ready) send("fit");
    });
    TcHmi.EventProvider.register("IvSimulationBack.onPressed", () => {
        TcHmi.Controls.get("Region_Center")?.setTargetContent("Pages/StartPage.content");
    });
    TcHmi.EventProvider.register("IvSimulationOpen.onPressed", () => {
        TcHmi.Controls.get("Region_Center")?.setTargetContent(content);
    });
})();
