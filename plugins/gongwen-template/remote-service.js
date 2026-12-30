import { safeError } from './lib/common.js';
import { toToolOutput } from './tool-output.js';

export const REMOTE_SERVICE_NAME = 'gongwenTemplate';
export function registerRemote(ctx, handlers, protocol = {}) {
  const { TypertRemoteService, Remote, RemoteError } = protocol;
  if (!TypertRemoteService || !Remote || !RemoteError) return;
  const initializers = [];
  async function call(method, args) {
    try { return toToolOutput(await handlers[method](...args)); }
    catch (e) {
      const safe = safeError(e);
      throw new RemoteError(safe.code,safe.message,{});
    }
  }
  class GongwenTemplateService extends TypertRemoteService {
    constructor(serviceCtx) {
      super(serviceCtx,REMOTE_SERVICE_NAME);
      for (const init of initializers) init.call(this);
    }
    async getStatus(signal) { return call('getStatus',arguments); }
    async getImportDraft(draftId, page, pageSize, quick) { return call('getImportDraft',arguments); }
    async listPickLines(draftId, item, from, query) { return call('listPickLines',arguments); }
    async updateImportDraft(draftId, expectedRevision, patch) { return call('updateImportDraft',arguments); }
    async previewImportDraft(draftId, expectedRevision, mode) { return call('previewImportDraft', arguments); }
    async previewOutput(outputPath) { return call('previewOutput', arguments); }
    async openDocument(kind, targetId, revision, sessionId, signal) { return call('openDocument', arguments); }
    async confirmImportDraft(draftId, expectedRevision, expectedCleanHash, sessionId, signal) { return call('confirmImportDraft',arguments); }
    async cancelImportDraft(draftId) { return call('cancelImportDraft',arguments); }
    async getWritingJob(jobId) { return call('getWritingJob',arguments); }
    async submitSupplementAndRender(jobId, expectedRevision, userFields, outputDir, sessionId, signal) { return call('submitSupplementAndRender',arguments); }
    async listTemplates(query, signal) { return call('listTemplates',arguments); }
    async getTemplateDetail(templateId, version, signal) { return call('getTemplateDetail',arguments); }
    async previewTemplate(templateId, version, mode, openExternal, signal) { return call('previewTemplate',arguments); }
    async deleteTemplate(templateId, expectedVersion, signal) { return call('deleteTemplate',arguments); }
  }
  for (const name of Object.keys(handlers)) {
    Remote(GongwenTemplateService.prototype[name], {
      kind:'method', name, static:false, private:false,
      addInitializer(init) { initializers.push(init); }
    });
  }
  ctx.plugin(GongwenTemplateService);
}
