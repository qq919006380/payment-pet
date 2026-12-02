import { sitePath } from './site-path';

const betaArchive = import.meta.env.PUBLIC_MAC_BETA_ARCHIVE;
export const macBetaUrl = betaArchive ? sitePath(`/downloads/${betaArchive}`) : undefined;
export const localMacDownload = import.meta.env.PUBLIC_PREVIEW_DOWNLOAD_URL;
export const macDownloadUrl = macBetaUrl ?? localMacDownload;
