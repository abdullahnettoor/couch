import type { ScreenPayload, View } from "../../shared/protocol.ts";
import { VIEW_LABELS } from "../../shared/protocol.ts";
import { homeAppSwitch } from "../../shared/home-apps.ts";
import { el, root } from "./dom.ts";
import { glassRow, splitPage } from "./glass.ts";
import { typingSlot } from "./typing.ts";

/** A Settings group page (Remotes and Devices, Library, Apps) or an App's page: one row per item. */
export function render(payload: ScreenPayload): void {
  const view = payload.state.view;
  const l = payload.listener;
  const menu = view === "settingsApps" ? payload.appMenu : undefined;
  const addApp = payload.grid.find((item) => item.id === "add-app");
  const textSize = payload.grid.find((i) => i.id === "text-size");
  const rows =
    view === "settingsApps"
      ? [
          ...(payload.homeApps ?? []).map((a) =>
            glassRow({
              id: a.id,
              label: a.label,
              focused: menu ? false : a.id === payload.focusedId,
              marked: a.id === menu?.id,
              switch: homeAppSwitch(payload.homeApps, a.id),
              logo: a.icon || undefined,
              ...(a.beta ? { value: "Beta" } : {}),
            }),
          ),
          ...(addApp && !menu
            ? [
                glassRow({
                  id: addApp.id,
                  label: addApp.label,
                  focused: addApp.id === payload.focusedId,
                }),
              ]
            : []),
          ...(textSize && !menu
            ? [
                glassRow({
                  id: textSize.id,
                  label: "Text size",
                  focused: textSize.id === payload.focusedId,
                  value: textSize.label.replace(/^Text size: /, ""),
                }),
              ]
            : []),
        ]
      : payload.grid.map((item) =>
          glassRow({
            id: item.id,
            label: item.label,
            focused: item.id === payload.focusedId,
            value: rowValue(item.id, payload),
          }),
        );
  const addAppPopup =
    view === "settingsApps" && (payload.screenTyping === "appUrl" || Boolean(payload.addingApp));

  splitPage(
    { icon: "gear" },
    [
      el("h1", "", VIEW_LABELS[view as View]),
      ...rows,
      ...(view === "settingsRemotes" && l
        ? [
            el(
              "p",
              "details-hint",
              l.available
                ? l.running
                  ? "Listener running · Couch will stay reachable"
                  : "Listener off"
                : "Available in the installed Couch.app",
            ),
          ]
        : []),
    ],
    { to: "settings", covered: !!menu || addAppPopup },
  );
  if (addAppPopup) {
    const backdrop = el("div", "add-app-overlay");
    const dialog = el("div", "add-app-dialog glass");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    if (payload.addingApp) {
      dialog.setAttribute("aria-label", "Scanning site");
      const bar = el("div", "add-app-progress");
      bar.append(el("div", "add-app-progress-bar"));
      dialog.append(
        el("h2", "", "Scanning site…"),
        el("p", "add-app-url", payload.addingApp.url),
        bar,
        el("p", "add-app-hint", "Checking title, icon, and layout"),
      );
    } else {
      dialog.setAttribute("aria-label", "Add app");
      const field = el("div", "add-app-field");
      field.append(typingSlot());
      const cancel = el("button", "g-pill", "Cancel") as HTMLButtonElement;
      cancel.type = "button";
      cancel.addEventListener("click", (event) => {
        event.stopPropagation();
        window.couch.send({ command: "typeCancel" });
      });
      const submit = el("button", "g-pill focused", "Scan & Add") as HTMLButtonElement;
      submit.type = "button";
      submit.addEventListener("click", (event) => {
        event.stopPropagation();
        window.couch.send({ command: "typeSubmit" });
      });
      const actions = el("div", "add-app-actions");
      actions.append(cancel, submit);
      backdrop.addEventListener("click", (event) => {
        if (event.target === backdrop) window.couch.send({ command: "typeCancel" });
      });
      dialog.append(
        el("h2", "", "Add app"),
        el("p", "add-app-hint", "Enter a website address to scan and add to Couch."),
        field,
        actions,
      );
    }
    backdrop.append(dialog);
    root.append(backdrop);
  }
  if (menu) {
    const box = el("div", "g-menu");
    box.append(
      el("h2", "", menu.label),
      ...payload.grid.map((item) =>
        glassRow({
          id: item.id,
          label: item.label,
          focused: item.id === payload.focusedId,
          chevron: false,
        }),
      ),
    );
    root.append(box);
  }
}

function rowValue(id: string, payload: ScreenPayload): string | undefined {
  switch (id) {
    case "add-phone":
      return "Show the QR code";
    case "forget-phones":
      return payload.state.remotes > 0 ? `${payload.state.remotes} connected` : undefined;
    case "listener":
      return payload.listener?.on ? "On" : "Off";
    case "details":
      return payload.details?.hint;
    case "addons":
      return `${payload.addons?.filter((a) => a.on).length ?? 0} on`;
    default:
      return undefined;
  }
}
