import { useRef, useState } from "react";

export interface ImportCsvButtonProps {
  onUploaded: () => void;
}

async function uploadFiles(files: FileList | File[]): Promise<void> {
  const formData = new FormData();
  for (const file of Array.from(files)) {
    formData.append("files", file);
  }
  const res = await fetch("/api/upload", { method: "POST", body: formData });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: "upload failed" }));
    throw new Error(body.error ?? "upload failed");
  }
}

export function ImportCsvButton({ onUploaded }: ImportCsvButtonProps) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    setUploading(true);
    try {
      await uploadFiles(files);
      onUploaded();
    } catch (err) {
      setError(err instanceof Error ? err.message : "upload failed");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="import-csv">
      <button
        type="button"
        className="btn btn-primary"
        data-testid="import-csv-button"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
      >
        {uploading ? "Uploading…" : "Import CSV"}
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept=".csv"
        style={{ display: "none" }}
        onChange={(e) => void handleFiles(e.target.files)}
        data-testid="upload-input"
      />
      {error && (
        <div className="import-csv-error" data-testid="upload-error">
          {error}
        </div>
      )}
    </div>
  );
}
