'use client';

import { useState } from 'react';
import { useEditorStore } from '../../store/editorStore';
import BeatTimelinePanel from './BeatTimelinePanel';
import CandidatePoolPanel from './CandidatePoolPanel';
import ContentConfigPanel from './ContentConfigPanel';
import LineTemplatePanel from './LineTemplatePanel';
import SimulationConsole from './SimulationConsole';
import { PERFORMANCE_SECTIONS } from './performanceHelpers';
import type { PerformanceSection } from './performanceHelpers';

export interface PerformanceModuleProps {
  /** 初始子页签（默认候选池），由外部壳层按需指定 */
  initialSection?: PerformanceSection;
}

/**
 * 演出编排模块：候选池 / 节拍时间线 / 台词模板 / 演出内容 / 演出模拟五个子页签。
 * 所有编辑写入 store 的 project；校验、模拟结果与预览由 store 统一驱动。
 */
export default function PerformanceModule({ initialSection = 'candidates' }: PerformanceModuleProps) {
  const [section, setSection] = useState<PerformanceSection>(initialSection);
  const project = useEditorStore((state) => state.project);
  const select = useEditorStore((state) => state.select);

  const openCandidate = (candidateId: string) => {
    select({ kind: 'candidate', id: candidateId });
    setSection('candidates');
  };

  const current = PERFORMANCE_SECTIONS.find((item) => item.id === section);

  return (
    <div className="perf-module" role="region" aria-label="演出编排">
      <header className="module-header">
        <div className="module-heading">
          <h2 className="module-title">演出编排</h2>
          <p className="module-subtitle">
            {current?.hint ?? ''} · 候选 {project.candidates.length} 条 · 台词模板 {project.lineTemplates.length} 条 ·
            规则与主项目 5.7 / 9.5 默认值一致
          </p>
        </div>
        <div className="module-tabs" role="tablist" aria-label="演出编排子页签">
          {PERFORMANCE_SECTIONS.map((item) => {
            const active = item.id === section;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? 'module-tab module-tab-active' : 'module-tab'}
                onClick={() => setSection(item.id)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      <div className="module-body">
        {section === 'candidates' ? <CandidatePoolPanel onOpenSection={setSection} /> : null}
        {section === 'timeline' ? <BeatTimelinePanel /> : null}
        {section === 'lines' ? <LineTemplatePanel onOpenCandidate={openCandidate} /> : null}
        {section === 'content' ? <ContentConfigPanel /> : null}
        {section === 'simulation' ? <SimulationConsole /> : null}
      </div>
    </div>
  );
}
