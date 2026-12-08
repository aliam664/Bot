// Which documents are Assetto Corsa logs (uhm-group-fun hands them to uhm-ai-assistant → log_check.ts).

/** log.txt, log (1).txt, errors.txt, custom_shaders_patch.log, … */
export const LOG_NAME = /^(log|errors|custom_shaders_patch|acs?_?log)\b[^/\\]{0,30}\.(txt|log)$/i;

/** Custom Shaders Patch crash reports: crash_20261208_182628.report (a ZIP of the logs). */
export const REPORT_NAME = /^crash(?:[ _\-(][^/\\]{0,60})?\.report$/i;

const nameOf = (m: any) => String(m?.document?.file_name || "").trim();

export const isLogFile = (m: any) => !!m?.document && (LOG_NAME.test(nameOf(m)) || REPORT_NAME.test(nameOf(m)));
