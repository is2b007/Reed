import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { AppearanceState, AutoSyncState, MenuCommand, MutationName, ReedDesktopApi, SaveStateEvent, UpdateState } from "./contract.js";

const saveListeners = new Set<(event: SaveStateEvent) => void>();
function emitSaveState(event: SaveStateEvent): void { for (const listener of saveListeners) listener(event); }
/** Runs a change and tells the save indicator how it goes. */
async function saving<T>(work: () => Promise<T>): Promise<T> {
  emitSaveState({ status: "saving" });
  try {
    const result = await work();
    emitSaveState({ status: "saved", at: new Date().toISOString() });
    return result;
  } catch (error) {
    emitSaveState({ status: "error", message: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

const api: ReedDesktopApi = {
  chooseProject: () => ipcRenderer.invoke("reed:choose-project") as Promise<string | null>,
  chooseNewProject: () => ipcRenderer.invoke("reed:choose-new-project") as Promise<string | null>,
  createProject: (root, input) => ipcRenderer.invoke("reed:create-project", root, input),
  openProject: (root) => ipcRenderer.invoke("reed:open-project", root),
  closeProject: () => ipcRenderer.invoke("reed:close-project"),
  getRecentProjects: () => ipcRenderer.invoke("reed:recent-projects"),
  forgetRecentProject: (root) => ipcRenderer.invoke("reed:forget-recent-project", root),
  clearRecentProjects: () => ipcRenderer.invoke("reed:clear-recent-projects"),
  getBootstrap: () => ipcRenderer.invoke("reed:bootstrap"),
  getConversation: (id) => ipcRenderer.invoke("reed:conversation", id),
  getChanges: (afterSequence) => ipcRenderer.invoke("reed:changes", afterSequence),
  mutate: (name: MutationName, input) => saving(() => ipcRenderer.invoke("reed:mutate", name, input)),
  validate: () => ipcRenderer.invoke("reed:validate"),
  findLines: (filters) => ipcRenderer.invoke("reed:find", filters),
  getStoryboardPicture: (relativePath) => ipcRenderer.invoke("reed:storyboard-picture", relativePath) as Promise<string>,
  takeInStoryboardDrawings: () => ipcRenderer.invoke("reed:storyboard-drawings"),
  getVoice: (lineId, language) => ipcRenderer.invoke("reed:voice", lineId, language) as Promise<string>,
  chooseVoice: () => ipcRenderer.invoke("reed:choose-voice") as Promise<string | null>,
  chooseStoryboardPicture: () => ipcRenderer.invoke("reed:choose-storyboard-picture") as Promise<string | null>,
  getNotes: () => ipcRenderer.invoke("reed:notes"),
  chooseNotesFolder: () => ipcRenderer.invoke("reed:choose-notes-folder"),
  readNote: (name) => ipcRenderer.invoke("reed:note", name),
  saveNote: (input) => saving(() => ipcRenderer.invoke("reed:save-note", input)),
  createNote: (name, text) => saving(() => ipcRenderer.invoke("reed:create-note", name, text)),
  openNote: (name) => ipcRenderer.invoke("reed:open-note", name),
  listNoteVersions: (name) => ipcRenderer.invoke("reed:note-versions", name),
  readNoteVersion: (name, id) => ipcRenderer.invoke("reed:note-version", name, id),
  getDroppedFilePath: (file) => webUtils.getPathForFile(file),
  getReviewDiff: () => ipcRenderer.invoke("reed:review-diff"),
  export: (kind, options) => ipcRenderer.invoke("reed:export", kind, options),
  getProjectGitStatus: () => ipcRenderer.invoke("reed:git-status"),
  initializeProjectGit: () => ipcRenderer.invoke("reed:git-init"),
  createProjectGitCheckpoint: (message) => ipcRenderer.invoke("reed:git-checkpoint", message),
  createProjectGitBranch: (name) => ipcRenderer.invoke("reed:git-branch", name),
  prepareProjectPullRequest: (input) => ipcRenderer.invoke("reed:git-pr-handoff", input),
  setProjectGitRemote: (url) => ipcRenderer.invoke("reed:git-remote", url),
  getProjectGitHubStatus: () => ipcRenderer.invoke("reed:github-status"),
  connectProjectGitHub: () => ipcRenderer.invoke("reed:github-connect"),
  createProjectGitHubRepository: (input) => ipcRenderer.invoke("reed:github-create-repository", input),
  connectProjectGitHubRepository: (repository) => ipcRenderer.invoke("reed:github-connect-repository", repository),
  fetchProjectGitHub: () => ipcRenderer.invoke("reed:github-fetch"),
  pushProjectGitHub: () => ipcRenderer.invoke("reed:github-push"),
  createProjectGitHubPullRequest: (input) => ipcRenderer.invoke("reed:github-pr-create", input),
  reviewProjectGitHubPullRequest: (input) => ipcRenderer.invoke("reed:github-pr-review", input),
  mergeProjectGitHubPullRequest: (number, strategy) => ipcRenderer.invoke("reed:github-pr-merge", number, strategy),
  getAppearance: () => ipcRenderer.invoke("reed:get-appearance"),
  setAppearance: (preference) => ipcRenderer.invoke("reed:set-appearance", preference),
  getUpdateState: () => ipcRenderer.invoke("reed:update-state"),
  checkForUpdates: () => ipcRenderer.invoke("reed:update-check"),
  installUpdate: () => ipcRenderer.invoke("reed:update-install"),
  setAutoUpdateCheck: (enabled) => ipcRenderer.invoke("reed:update-auto", enabled),
  getAutoSyncState: () => ipcRenderer.invoke("reed:auto-sync-state"),
  setAutoSync: (settings) => ipcRenderer.invoke("reed:auto-sync-set", settings),
  runAutoSync: () => ipcRenderer.invoke("reed:auto-sync-run"),
  openUpdateRelease: () => ipcRenderer.invoke("reed:update-release-page"),
  revealInFinder: (filePath) => ipcRenderer.invoke("reed:reveal", filePath),
  listBackups: () => ipcRenderer.invoke("reed:backups"),
  restoreBackup: (backupId, confirmation) => ipcRenderer.invoke("reed:restore-backup", backupId, confirmation),
  setActiveWorkspace: (workspace) => ipcRenderer.invoke("reed:active-workspace", workspace),
  onMenuCommand: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, command: MenuCommand) => listener(command);
    ipcRenderer.on("reed:menu-command", handler);
    return () => ipcRenderer.removeListener("reed:menu-command", handler);
  },
  onSaveState: (listener) => {
    saveListeners.add(listener);
    return () => { saveListeners.delete(listener); };
  },
  onAppearanceChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AppearanceState) => listener(state);
    ipcRenderer.on("reed:appearance-changed", handler);
    return () => ipcRenderer.removeListener("reed:appearance-changed", handler);
  },
  onAutoSyncState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AutoSyncState) => listener(state);
    ipcRenderer.on("reed:auto-sync-changed", handler);
    return () => ipcRenderer.removeListener("reed:auto-sync-changed", handler);
  },
  onUpdateState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateState) => listener(state);
    ipcRenderer.on("reed:update-state-changed", handler);
    return () => ipcRenderer.removeListener("reed:update-state-changed", handler);
  },
};

contextBridge.exposeInMainWorld("reed", api);
