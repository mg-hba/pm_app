import { useEffect, useState } from 'react';
import { DEFAULT_PREFS, formatDate, type UserLocalePrefs } from '../../i18n';

interface VersionRecord {
  id: number;
  version: string;
  release_date: string;
  title: string;
  summary: string;
  changes: string[];
  doc_filename: string;
}

interface DocFile {
  filename: string;
  version?: string;
  size_bytes: number;
  content: string;
}

interface VersionsBodyProps {
  currentVersion: string;
  versions: VersionRecord[];
  docsFiles: DocFile[];
  prefs?: UserLocalePrefs;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onCloseSelf: () => void;
}

export function VersionsBody({
  currentVersion,
  versions,
  docsFiles,
  prefs = DEFAULT_PREFS,
  onRegisterSave,
  onRegisterCancel,
  onCloseSelf,
}: VersionsBodyProps) {
  const [selectedVersion, setSelectedVersion] = useState<string>(
    versions[0]?.version || currentVersion,
  );
  const [selectedDoc, setSelectedDoc] = useState<string>(
    versions[0]?.doc_filename || docsFiles[0]?.filename || '',
  );

  useEffect(() => {
    onRegisterSave(async () => {
      onCloseSelf();
    });
    onRegisterCancel(() => {
      onCloseSelf();
    });
  }, [onRegisterSave, onRegisterCancel, onCloseSelf]);

  const activeDoc =
    docsFiles.find((d) => d.filename === selectedDoc || d.version === selectedVersion) ??
    docsFiles[0] ??
    null;

  const handleSelectVersion = (ver: VersionRecord) => {
    setSelectedVersion(ver.version);
    const matchedDoc =
      docsFiles.find((d) => d.version === ver.version || d.filename === ver.doc_filename) ?? null;
    if (matchedDoc) {
      setSelectedDoc(matchedDoc.filename);
    }
  };

  return (
    <div className="space-y-5 text-xs">
      {/* Version Header Banner (Zero code/file download links inside PM app) */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
            نسخه فعلی سامانه:{' '}
            <span className="font-mono-tabular text-blue-700 dark:text-blue-400">{currentVersion}</span>
          </div>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            با کلیک روی هر نسخه می‌توانید تاریخچه تغییرات و مستندات فنی همان نسخه را مطالعه کنید.
          </p>
        </div>
      </div>

      {/* Interactive Version Selector Cards */}
      <div className="space-y-3">
        {versions.map((ver) => {
          const isSelected = ver.version === selectedVersion;
          return (
            <div
              key={ver.version}
              onClick={() => handleSelectVersion(ver)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleSelectVersion(ver);
                }
              }}
              className={`rounded-xl border p-4 space-y-3 transition-colors cursor-pointer ${
                isSelected
                  ? 'border-blue-600 dark:border-blue-500 bg-blue-50/30 dark:bg-blue-950/20'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    نسخه <span className="font-mono-tabular">{ver.version}</span> — {ver.title}
                  </h3>
                  <p className="text-slate-500 dark:text-slate-400 mt-0.5">{ver.summary}</p>
                </div>
                <div className="text-left">
                  <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
                    {formatDate(ver.release_date, prefs)}
                  </span>
                  <div className="text-[11px] font-mono-tabular text-blue-700 dark:text-blue-400 mt-0.5">
                    مستند نسخه: {ver.doc_filename}
                  </div>
                </div>
              </div>

              <ul className="space-y-1.5 list-disc pr-5 text-slate-700 dark:text-slate-300 leading-relaxed">
                {ver.changes.map((chg, idx) => (
                  <li key={idx}>{chg}</li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>

      {/* Read-Only Version Release Notes Viewer */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
          <span className="font-semibold text-slate-800 dark:text-slate-200 ml-2">
            توضیحات تفصیلی تغییرات نسخه‌ها:
          </span>
          {docsFiles.map((doc) => (
            <button
              key={doc.filename}
              type="button"
              onClick={() => {
                setSelectedDoc(doc.filename);
                if (doc.version) setSelectedVersion(doc.version);
              }}
              className={`px-3 py-1 rounded-md font-mono-tabular transition-colors cursor-pointer ${
                activeDoc?.filename === doc.filename
                  ? 'bg-blue-700 text-white'
                  : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {doc.filename}
            </button>
          ))}
        </div>

        <pre className="p-4 text-xs leading-6 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300 max-h-96 overflow-y-auto">
          {activeDoc ? activeDoc.content : 'توضیحات نسخه در دسترس نیست.'}
        </pre>
      </div>
    </div>
  );
}
