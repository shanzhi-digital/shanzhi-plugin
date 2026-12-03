export const DEFAULT_SNAPSHOT_INSTRUCTIONS = '依据所选问题和允许的表结构完成任务，不编造数据。';

export function buildSnapshotPrompt({ kind, answerMode, planned, instructions }) {
  return `你正在执行Web提交的不可变数据快照任务。仅使用 question_set_snapshot_task 工具处理当前数据源。\n` +
    `先用read读取全部目录页；快照之外的表不可使用，不得访问PG、Web接口或其他数据工具。\n` +
    (kind === 'answer' ? '为read返回的每个待处理item重新查询答案，不调用plan。\n' :
      planned ? '候选计划已保留，不调用plan；只处理read返回的待处理item。\n' : '用plan一次提交当前源的候选；避免与已有问题重复，遵守remainingCandidates全局额度，无法生成时说明reason。\n') +
    (answerMode === 'none' ? '只生成问题。禁止调用sample、query、answer；plan可附当前源tableIds，然后finish。\n' :
      '可用sample查看真实样本；用query逐题申请Web执行只读SQL。每题查询后立即用answer提交答案或fail-item说明失败，再查询下一题，不得先查完多题再批量回答。同题可执行多条SQL，失败可调整SQL；只有query返回的本题queryRequestId可用于answer的queryIds，不能把样本当答案依据。所有待处理项有答案或失败原因后finish。\n') +
    (kind === 'generalize' && answerMode === 'query' ? 'plan返回的items包含全部选定原题和新候选，先原题后新题逐题处理。原题保留ID和问题文本，无论是否已有答案都重新查询；旧答案仅供参考，不能作为本次查询依据。候选数量上限只计算新题，候选为零也必须处理原题。重试仅处理返回的未完成项，不重查已成功项。\n' : '') +
    `问题已有及plan选定的关联表会保留，成功答案引用的查询涉及表将去重追加；queries只记录真实查询依据。\n` +
    `必须调用finish完成任务，普通聊天结束不算完成。业务要求：${instructions || DEFAULT_SNAPSHOT_INSTRUCTIONS}`;
}
