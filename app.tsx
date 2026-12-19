// @ai-ecoverse/bb-plugin-decisions — an action-oriented replacement for bb's
// sidebar thread list, and a reference for `app.slots.experimental_threadList`.
//
// Active threads are grouped by who acts next. Every section orders by when
// each thread arrived on it, most recent first.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import "./app.css";
import { ThreadInbox } from "./components/inbox/thread-inbox";
import { GithubWebhookSettings } from "./components/github-webhook-settings";
import {
  DecisionInbox,
  DecisionInboxNewThreadTab,
  DecisionInboxThreadTab,
} from "./components/decisions/decision-inbox";
import {
  ThreadDecisionsDetails,
  ThreadDecisionsSummary,
  useThreadDecisionsVisible,
} from "./components/decisions/thread-decisions";

import { mountNewThreadFabStyle } from "./components/inbox/new-thread-fab-style";
import { LinearRail } from "./components/nav/linear-rail";
import { RailHeader } from "./components/nav/rail-header";
import { CapyNavigation } from "./components/nav/capy-navigation";
import { archiveThread, canSettleThread } from "./lib/sidebar-actions-bridge";
import { newThreadHeaderAction, settleHeaderAction } from "./lib/header-actions";
import { coordinatorThreadAction } from "./components/decisions/coordinator-action";
import { disposeCaptainAvailability } from "./hooks/use-captain";
import { cancelComposeKeyboardHandoff } from "./lib/compose-keyboard";
import { mountPhoneDrawer } from "./lib/phone-drawer";
import { mountPhoneDrawerStyle } from "./lib/phone-drawer-style";

export default definePluginApp((app) => {
  // Versions up to 0.4.x cached the shelves and provider marks in web storage,
  // which bb's uninstall never clears. Drop those entries on the way in.
  try {
    for (const key of ["decisions:v1:lifecycle-rows", "decisions:v1:providers"]) {
      localStorage.removeItem(key);
    }
  } catch {
    // No web storage here, so nothing was ever left behind.
  }

  app.slots.experimental_threadList({
    id: "inbox",
    title: "Decisions (Inbox)",
    description: "Next Action and Waiting, with the newest arrivals first.",
    component: ThreadInbox,
  });

  // Automatic chooses the first third-party provider. Keep explicit Capy picks intact.
  app.slots.experimental_sidebarNavigation({
    id: "linear-rail",
    title: "Decisions (Linear Rail)",
    placement: "rail",
    component: LinearRail,
    headerComponent: RailHeader,
  });

  app.slots.experimental_sidebarNavigation({
    id: "capy-list",
    title: "Decisions (Capy List)",
    description: "Capy-style rows above the thread list, Search included.",
    placement: "list",
    component: CapyNavigation,
  });

  // On a phone, New thread and Settle are rows of the open thread's "…" menu.
  app.slots.experimental_threadAction(newThreadHeaderAction);
  app.slots.experimental_threadAction(settleHeaderAction);
  // Make a root thread a coordinator or take it off, in every thread menu.
  app.slots.experimental_threadAction(coordinatorThreadAction);

  // On a phone the thread list floats a New thread pill in place of bb's
  // New thread navigation row.
  app.contentScripts.register({
    id: "new-thread-fab-style",
    mount: ({ signal }) => mountNewThreadFabStyle(document, signal),
  });

  app.commands.register({
    id: "settle-thread",
    title: "Decisions: settle thread",
    // Hidden on a thread that stays open, such as a Captain (lib/long-lived).
    isAvailable: ({ threadId }) => threadId !== null && canSettleThread(threadId),
    run: ({ threadId }) => {
      if (threadId !== null) archiveThread(threadId);
    },
  });

  // Threads that need the user: failures, questions, decision cards and
  // unread turns, each with the actions to clear it from the homepage.
  app.slots.homepageSection({
    id: "decisions",
    title: "Decisions",
    component: DecisionInbox,
  });

  // The same list in the right panel's New tab launcher, on a thread and on
  // the New thread screen.
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "decision-inbox",
    title: "Decision inbox",
    icon: "ListTodo",
    layout: "padded",
    component: DecisionInboxThreadTab,
  });
  app.slots.experimental_newThreadPanelAction({
    id: "decision-inbox",
    title: "Decision inbox",
    icon: "ListTodo",
    layout: "padded",
    component: DecisionInboxNewThreadTab,
  });

  // A thread's open decision card, above its composer. Banner only, so it
  // shows above the composer in wide panes too, not in the side card.
  app.slots.experimental_threadContextItem({
    id: "decisions",
    title: "Open decisions",
    group: "0_decisions",
    banner: {
      summary: ThreadDecisionsSummary,
      details: ThreadDecisionsDetails,
      useVisible: useThreadDecisionsVisible,
    },
  });

  app.slots.settingsSection({
    id: "github-webhooks",
    title: "GitHub webhooks",
    description: "Realtime PR badges through a webhook-only Cloudflare tunnel.",
    component: GithubWebhookSettings,
  });

  // The phone drawer dismisses the keyboard as it opens and plays a light
  // haptic once fully open.
  app.contentScripts.register({
    id: "phone-drawer",
    mount: ({ signal }) => {
      const disposeEffects = mountPhoneDrawer(document, signal);
      const disposeStyle = mountPhoneDrawerStyle(document, signal);
      return () => {
        cancelComposeKeyboardHandoff(document);
        disposeEffects();
        disposeStyle();
      };
    },
  });

  // Unsubscribe Captain availability listeners when this bundle swaps or disables.
  app.contentScripts.register({
    id: "captain-availability",
    mount: () => disposeCaptainAvailability,
  });
});
