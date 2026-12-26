export type LocalReviewer = "codex" | "claude";
export type LocalReview = { reviewer: LocalReviewer; text: string; failed?: boolean };
export const isQwen = (name:string) => /^(?:library\/)?qwen(?:[0-9.]+)?(?:[-_][a-z0-9_.-]+)?:/i.test(name);
export interface Model {
  name: string; size: number; installed: boolean; tools?: boolean; digest?: string;
  downloadBlocked?: boolean; cached?: number;
  fit: "likely" | "limited" | "unknown"; reason: string;
}
export interface Inventory {
  root?: string; host: string; remote: boolean; available: boolean; error?: string;
  hardware: { cpu: string; gpu: string; ram: number; freeDisk: number | null } | null;
  resumeLocal?: boolean; sessionMemory?: boolean; testCommands?: boolean; councilPipeline?: boolean; reviewers?: LocalReviewer[];
  recommended?: string;
  models: Model[];
}
export interface Message { sharedCheckpoint?: LocalReviewer; stage?: string; role: "user" | "assistant" | "tool"; content: string; interrupted?: boolean; call?: { name:string; args:unknown }; toolName?:string; review?:LocalReview }
export interface Chat {
  closedRevision?: string; memory?: string; revision?: string; id: string; model: string; digest: string; cwd: string; host: string; messages: Message[];
}
export interface Proposal { id: string; name: string; details: string }
export type LocalEvent =
  | {type:"delta"; text:string}
  | {type:"progress"; status:string; completed?:number; total?:number}
  | {type:"done"; speed?:number; chat?:Chat; proposal?:Proposal}
  | {type:"error"; error:string; chat?:Chat};
