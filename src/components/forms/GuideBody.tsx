import { useEffect, useState } from 'react';
import type { GuideSection } from '../../types/pm';

interface GuideBodyProps {
  version: string;
  sections: GuideSection[];
  initialSection?: string;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onCloseSelf: () => void;
}

export function GuideBody({
  version,
  sections,
  initialSection,
  onRegisterSave,
  onRegisterCancel,
  onCloseSelf,
}: GuideBodyProps) {
  const [activeId, setActiveId] = useState<string>(initialSection || sections[0]?.id || '');

  useEffect(() => {
    onRegisterSave(async () => onCloseSelf());
    onRegisterCancel(() => onCloseSelf());
  }, [onRegisterSave, onRegisterCancel, onCloseSelf]);

  const activeSection = sections.find((s) => s.id === activeId) ?? sections[0] ?? null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
      {/* Sections List */}
      <div className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-1.5">
        <div className="px-2 pb-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <span className="font-semibold text-slate-800 dark:text-slate-200">فهرست بخش‌های راهنما</span>
          <span className="font-mono-tabular text-slate-400">v{version}</span>
        </div>

        {sections.map((sec) => (
          <button
            key={sec.id}
            type="button"
            onClick={() => setActiveId(sec.id)}
            className={`w-full text-right px-3 py-2.5 rounded-lg transition-colors cursor-pointer ${
              activeSection?.id === sec.id
                ? 'bg-blue-700 text-white font-semibold'
                : 'text-slate-700 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-900'
            }`}
          >
            {sec.title}
          </button>
        ))}
      </div>

      {/* Section Details */}
      <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        {activeSection ? (
          <>
            <div className="pb-3 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">{activeSection.title}</h3>
              <p className="text-slate-500 dark:text-slate-400 mt-1">{activeSection.summary}</p>
            </div>
            <ul className="space-y-3 leading-relaxed text-slate-700 dark:text-slate-300 list-disc pr-5">
              {activeSection.details.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          </>
        ) : (
          <div className="py-12 text-center text-slate-500">بخشی برای نمایش یافت نشد.</div>
        )}
      </div>
    </div>
  );
}
