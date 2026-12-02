import React, { useRef, useState } from 'react';
import { UploadCloud, CheckCircle2, Loader2, ArrowRight, X, ShieldAlert } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { fetchFileStatusApi, uploadProjectFileApi } from '../services/cadFilesApi';

interface FileUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function FileUploadModal({ isOpen, onClose }: FileUploadModalProps) {
  const { activeProject, setActivePage } = useApp();
  const [stage, setStage] = useState<'idle' | 'uploading' | 'processing' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [uploadedFilename, setUploadedFilename] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList?.length || !activeProject) return;
    const file = fileList[0];
    setUploadedFilename(file.name);
    setErrorMsg(null);
    setStage('uploading');
    setProgress(10);

    try {
      const res = await uploadProjectFileApi(activeProject.id, file, (pct) => setProgress(pct));
      setStage('processing');
      for (let i = 0; i < 20; i++) {
        const st = await fetchFileStatusApi(res.file.id);
        if (!['QUEUED', 'PROCESSING', 'PENDING'].includes(st.processingStatus)) {
          setStatusNote(
            st.conversionGuidance
              ? `${st.processingStatus}: ${st.conversionGuidance}`
              : `Processed (${st.processingStatus})`
          );
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      setStage('done');
    } catch (err: any) {
      setErrorMsg(err?.message || 'File validation or upload failed');
      setStage('error');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/50 backdrop-blur-xs p-4 font-sans">
      <div className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] w-full max-w-xl shadow-modal overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] flex items-center justify-between bg-[#F8FAFC] dark:bg-[#162236]">
          <div className="flex items-center gap-2">
            <UploadCloud size={16} className="text-[#2563EB]" />
            <h2 className="text-xs font-mono font-bold uppercase tracking-wider">
              Upload CAD / CAM / Drawing File
            </h2>
          </div>
          <button type="button" onClick={onClose} className="text-[#64748B] hover:text-[#172033]">
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs font-mono">
          {!activeProject ? (
            <div className="p-3 rounded bg-[#FEF2F2] text-[#B91C1C]">
              Select an active project before uploading CAD/CAM files.
            </div>
          ) : (
            <div
              onClick={() => inputRef.current?.click()}
              className="p-6 rounded-[8px] border-2 border-dashed border-[#CBD5E1] dark:border-[#334155] text-center cursor-pointer hover:border-[#2563EB]"
            >
              <input
                ref={inputRef}
                type="file"
                className="hidden"
                accept=".step,.stp,.iges,.igs,.stl,.obj,.dxf,.nc,.tap,.gcode,.cnc,.sldprt,.sldasm,.slddrw,.ipt,.iam,.idw,.f3d"
                onChange={(e) => handleFiles(e.target.files)}
              />
              <UploadCloud size={26} className="mx-auto text-[#2563EB] mb-2" />
              <div className="font-semibold">Click to select STEP, IGES, STL, OBJ, DXF, G-code, or Native CAD</div>
              <div className="text-[11px] text-[#64748B] mt-1">Target Project: {activeProject.name}</div>
            </div>
          )}

          {(stage === 'uploading' || stage === 'processing') && (
            <div className="p-3 rounded bg-[#EFF6FF] dark:bg-[#17233B] flex items-center gap-2 text-[#2563EB]">
              <Loader2 size={15} className="animate-spin" />
              <span>{stage === 'uploading' ? `Uploading ${uploadedFilename} (${progress}%)...` : `Parsing ${uploadedFilename}...`}</span>
            </div>
          )}

          {stage === 'done' && (
            <div className="p-3 rounded bg-[#ECFDF5] dark:bg-[#0F2A22] text-[#047857] dark:text-[#6EE7B7] space-y-2">
              <div className="flex items-center gap-2 font-bold">
                <CheckCircle2 size={15} /> {uploadedFilename} ingested
              </div>
              {statusNote && <div>{statusNote}</div>}
              <button
                onClick={() => {
                  onClose();
                  setActivePage('files');
                }}
                className="px-3 py-1.5 rounded bg-[#2563EB] text-white font-semibold inline-flex items-center gap-1.5"
              >
                Open in CAD/CAM Files Workspace <ArrowRight size={13} />
              </button>
            </div>
          )}

          {stage === 'error' && errorMsg && (
            <div className="p-3 rounded bg-[#FEF2F2] text-[#B91C1C] flex items-center gap-2">
              <ShieldAlert size={15} /> {errorMsg}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
