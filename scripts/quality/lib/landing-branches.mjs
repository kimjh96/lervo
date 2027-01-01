// The branch that joins the heads of a landing (ADR-1047). It is built with GitHub's own merges. Only a
// head GitHub calls a conflict is merged again with Git (ADR-1083); that touches no checkout either.
import { refusedCall, refusedWith } from "./ci-github-rest.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { firstConflict, mergeWithGit } from "./landing-git-merge.mjs";

export function landingBranches({ api, repository, git }) {
  const at = (path) => `repos/${repository}/${path}`;
  const post = (path, body) => api(at(path), { method: "POST", body });

  /** The merge of `head` into `branch`, as the outcome of `join`; anything else throws. */
  const mergeInto = async (branch, head, message) => {
    try {
      const merge = await post("merges", { base: branch, head, commit_message: message });
      return { outcome: merge === null ? "contained" : "joined" };
    } catch (error) {
      if (!refusedWith(error, 409) || error.workflowText) throw error;
      return { outcome: await mergeWithGit({ git, api, repository, branch, head, message }) };
    }
  };

  return {
    /** The commit `main` is on. */
    async mainHead() {
      return (await api(at(`git/ref/heads/${MAIN_BRANCH}`))).object.sha;
    },

    /** The commit `branch` is on. */
    async branchHead(branch) {
      return (await api(at(`git/ref/heads/${branch}`))).object.sha;
    },

    /** Creates `branch` at `sha`; false when it exists already. */
    async createBranch(branch, sha) {
      try {
        await post("git/refs", { ref: `refs/heads/${branch}`, sha });
        return true;
      } catch (error) {
        if (!refusedWith(error, 422)) throw error;
        // GitHub answers 422 for other reasons too; a branch that is not there throws here.
        await api(at(`git/ref/heads/${branch}`));
        return false;
      }
    },

    /**
     * Merges `head` into `branch`. The `outcome` is `joined`, `contained` when it is already there,
     * `conflicts`, `changed` when GitHub did not keep Git's merge as it is, `workflow_text` when the
     * login may not write the merged text of a workflow file, or `refused` with GitHub's HTTP
     * `status`: GitHub refused this head twice while it still answered for the branch, so neither the
     * branch nor the login's limits are the reason.
     */
    async join(branch, head, message) {
      try {
        return await mergeInto(branch, head, message);
      } catch (error) {
        if (error.workflowText) return { outcome: "workflow_text" };
        if (!refusedCall(error)) throw error;
      }
      await api(at(`git/ref/heads/${branch}`));
      try {
        return await mergeInto(branch, head, message);
      } catch (error) {
        if (!refusedCall(error)) throw error;
        return { outcome: "refused", status: error.status };
      }
    },

    /** The first of `commits` that `head` conflicts with, or null; see `firstConflict`. */
    firstConflict: async (values) => firstConflict({ git, ...values }),

    async deleteBranch(branch) {
      try {
        await api(at(`git/refs/heads/${branch}`), { method: "DELETE" });
      } catch (error) {
        // GitHub deletes a merged branch itself, and another driver may have been first.
        if (!refusedWith(error, 404, 422)) throw error;
      }
    },
  };
}
