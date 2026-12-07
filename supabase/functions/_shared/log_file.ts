// Which documents are Assetto Corsa logs (uhm-group-fun hands them to uhm-ai-assistant → log_check.ts).

/** log.txt, log (1).txt, errors.txt, custom_shaders_patch.log, … */
export const LOG_NAME = /^(log|errors|custom_shaders_patch|acs?_?log)\b[^/\\]{0,30}\.(txt|log)$/i;

export const isLogFile = (m: any) => !!m?.document && LOG_NAME.test(String(m.document.file_name || "").trim());
