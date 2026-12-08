import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  BUNDLED_SKILL_NAMES,
  SKILLS_DIR,
  SKILL_PROVIDER_NAME,
  createSkillProvider,
  parseSkillFile,
  setupKaneo,
} from './index.js';

const HOST_TOOLS = new Set(['skill', 'read', 'query_result_chart']);
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const DESCRIPTION_MAX = 500;

const workDir = mkdtempSync(join(tmpdir(), 'kaneo-skills-'));
const configPath = join(workDir, 'dsh-config.json');
test.after(() => rmSync(workDir, { recursive: true, force: true }));

function registeredToolNames() {
  const tools = [];
  const ctx = {
    tools: { register(def) { tools.push(def.name); } },
    get(name) { return name === 'tools' ? this.tools : undefined; },
    effect() {},
  };
  const inst = setupKaneo(ctx, { configPath });
  inst.dispose();
  return new Set(tools);
}

function listFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

function frontmatterOf(raw) {
  const block = /^---\n([\s\S]*?)\n---\n/u.exec(raw);
  assert.ok(block, '缺少 frontmatter');
  return Object.fromEntries(
    block[1].split('\n').map((line) => {
      const pair = /^([A-Za-z][\w-]*): (.+)$/u.exec(line);
      assert.ok(pair, `frontmatter 每行都应是 key: value，实际：${line}`);
      return [pair[1], pair[2]];
    }),
  );
}

test('skills 目录正好包含登记的 4 个 skill', () => {
  const dirs = readdirSync(SKILLS_DIR).filter((e) => statSync(join(SKILLS_DIR, e)).isDirectory());
  assert.deepEqual(dirs.sort(), [...BUNDLED_SKILL_NAMES].sort());
  assert.equal(BUNDLED_SKILL_NAMES.length, 4);
});

test('每个 SKILL.md 的 frontmatter 合法且不含 YAML 特殊标量陷阱', () => {
  for (const skillName of BUNDLED_SKILL_NAMES) {
    const raw = readFileSync(join(SKILLS_DIR, skillName, 'SKILL.md'), 'utf8');
    const meta = frontmatterOf(raw);
    assert.deepEqual(Object.keys(meta).sort(), ['description', 'name']);
    assert.match(meta.name, SKILL_NAME);
    assert.equal(meta.name, skillName);
    assert.ok(meta.name.startsWith('kaneo-'));
    assert.ok(meta.description.length > 0 && meta.description.length <= DESCRIPTION_MAX);
    assert.doesNotMatch(meta.description, /: | #|^[-?:,[\]{}#&*!|>'"%@`]/u);
    const parsed = parseSkillFile(raw, skillName);
    assert.equal(parsed.description, meta.description);
    assert.ok(!parsed.content.startsWith('---'));
  }
});

test('所有 SKILL.md 点名的蛇形工具都真实存在，且覆盖全部 11 个注册工具', () => {
  const tools = registeredToolNames();
  assert.equal(tools.size, 11);
  const seen = new Set();
  for (const skillName of BUNDLED_SKILL_NAMES) {
    for (const file of listFiles(join(SKILLS_DIR, skillName)).filter((f) => f.endsWith('.md'))) {
      const content = readFileSync(file, 'utf8');
      for (const [, span] of content.matchAll(/`([^`\n]+)`/gu)) {
        const tool = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?:\(.*\))?$/u.exec(span)?.[1];
        if (!tool) continue;
        seen.add(tool);
        assert.ok(tools.has(tool) || HOST_TOOLS.has(tool), `${relative(SKILLS_DIR, file)} 引用了不存在的工具 ${tool}`);
      }
    }
  }
  for (const tool of tools) {
    assert.ok(seen.has(tool), `skill 正文里应当覆盖工具 ${tool}`);
  }
});

test('references、templates 双向存在校验', () => {
  for (const skillName of BUNDLED_SKILL_NAMES) {
    const dir = join(SKILLS_DIR, skillName);
    const body = readFileSync(join(dir, 'SKILL.md'), 'utf8');
    const resources = listFiles(dir).map((f) => relative(dir, f).split('\\').join('/')).filter((f) => f !== 'SKILL.md');
    for (const file of resources) assert.ok(body.includes(`\`${file}\``));
    for (const [, p] of body.matchAll(/`((?:references|templates)\/[^`]+)`/gu)) {
      assert.ok(existsSync(join(dir, p)));
    }
  }
});

test('createSkillProvider 列出 4 个候选、按需读取正文并在文件缺失时失效目录', async () => {
  const provider = createSkillProvider();
  assert.equal(provider.name, SKILL_PROVIDER_NAME);
  const { candidates, complete } = await provider.list({});
  assert.equal(complete, true);
  assert.equal(candidates.length, 4);
  const first = await provider.get(candidates[0], {});
  assert.ok(first.content.startsWith('# '));
  assert.equal(first.rank, undefined);

  const root = join(workDir, 'fixture');
  mkdirSync(join(root, 'good-skill'), { recursive: true });
  writeFileSync(join(root, 'good-skill', 'SKILL.md'), '---\nname: good-skill\ndescription: 好\n---\n\n# 标题\n');
  let invalidated = 0;
  const custom = createSkillProvider({
    skillsDir: root,
    skillNames: ['good-skill', 'missing-skill'],
    control: { invalidate: () => { invalidated += 1; } },
  });
  const res = await custom.list({});
  assert.equal(res.candidates.length, 1);
  rmSync(join(root, 'good-skill', 'SKILL.md'));
  assert.equal(await custom.get(res.candidates[0], {}), undefined);
  assert.equal(invalidated, 1);
});
