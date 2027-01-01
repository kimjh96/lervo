// The commit statuses of a head that hold its request to land (ADR-1047, ADR-1097).
import { STATUS_DESCRIPTION_LIMIT } from "./ci-github-rest.mjs";
import { LANDING_CONTEXT, URGENT_CONTEXT } from "./landing-queue.mjs";

// The most contexts GitHub lists on one page.
const STATUSES_PER_PAGE = 100;

export function landingStatuses({ api, repository }) {
  const at = (path) => `repos/${repository}/${path}`;
  const post = (path, body) => api(at(path), { method: "POST", body });

  return {
    /** The newest status of the landing context on `head`, or null. */
    async landingStatus(head) {
      const { statuses } = await api(at(`commits/${head}/status?per_page=${STATUSES_PER_PAGE}`));
      return statuses.find(({ context }) => context === LANDING_CONTEXT) ?? null;
    },

    /** The statuses of the landing context on `head`, newest first, each page only when it is needed. */
    async *landingStatuses(head) {
      for (let page = 1; ; page += 1) {
        const listed = await api(
          at(`commits/${head}/statuses?per_page=${STATUSES_PER_PAGE}&page=${page}`),
        );
        for (const { context, state, description, target_url: targetUrl } of listed)
          if (context === LANDING_CONTEXT) yield { state, description, targetUrl };
        if (listed.length < STATUSES_PER_PAGE) return;
      }
    },

    /** Writes the landing status of `head`; `link` is the page the status opens. */
    async writeStatus(head, state, description, link) {
      await post(`statuses/${head}`, {
        state,
        context: LANDING_CONTEXT,
        description: description.slice(0, STATUS_DESCRIPTION_LIMIT),
        ...(link ? { target_url: link } : {}),
      });
    },

    /** Puts `head` before the others; `description` names why. A pass, so it holds back no merge. */
    async markUrgent(head, description) {
      await post(`statuses/${head}`, { state: "success", context: URGENT_CONTEXT, description });
    },
  };
}
