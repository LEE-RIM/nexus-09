const installButton = document.querySelector("#installAppButton");
let pendingInstallPrompt = null;

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  pendingInstallPrompt = event;
  installButton.hidden = false;
});

installButton.addEventListener("click", async () => {
  if (!pendingInstallPrompt) return;

  const promptEvent = pendingInstallPrompt;
  pendingInstallPrompt = null;
  installButton.hidden = true;
  try {
    await promptEvent.prompt();
    await promptEvent.userChoice;
  } catch (error) {
    console.error("Could not open the NEXUS-09 install prompt.", error);
  }
});

window.addEventListener("appinstalled", () => {
  pendingInstallPrompt = null;
  installButton.hidden = true;
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js", { scope: "./" })
      .catch((error) => console.error("Could not register the NEXUS-09 offline app shell.", error));
  });
}
