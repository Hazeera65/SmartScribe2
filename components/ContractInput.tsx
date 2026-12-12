"use client";

import { useState } from "react";

const SAMPLE_CONTRACT = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

contract VulnerableVault {
    mapping(address => uint256) public balances;

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    function withdraw(uint256 amount) external {
        require(balances[msg.sender] >= amount, "insufficient balance");
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "transfer failed");
        balances[msg.sender] -= amount; // state updated AFTER external call: reentrancy
    }
}
`;

interface Props {
  onAnalyze: (input: { sourceCode?: string; address?: string }) => void;
  busy: boolean;
}

/** Same limit the API enforces, checked here too so large files fail before upload. */
const MAX_UPLOAD_BYTES = 200_000;

export function ContractInput({ onAnalyze, busy }: Props) {
  const [mode, setMode] = useState<"paste" | "upload" | "address">("paste");
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [fileInfo, setFileInfo] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  async function handleFile(file: File | undefined) {
    setFileError(null);
    setFileInfo(null);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".sol")) {
      setFileError("Choose a Solidity file with the .sol extension.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setFileError(`The file is ${Math.round(file.size / 1000)} KB. The limit is ${MAX_UPLOAD_BYTES / 1000} KB.`);
      return;
    }
    const text = await file.text();
    setCode(text);
    setFileInfo(`Loaded ${file.name} (${text.split("\n").length} lines). Review it below, then run the analysis.`);
    setMode("paste");
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "address") {
      if (address.trim()) onAnalyze({ address: address.trim() });
    } else if (code.trim()) {
      onAnalyze({ sourceCode: code });
    }
  }

  const tab = (id: typeof mode, label: string) => (
    <button
      type="button"
      onClick={() => setMode(id)}
      aria-pressed={mode === id}
      className={`rounded-md px-3 py-1.5 ${mode === id ? "bg-accent text-bg" : "border border-border text-slate-300"}`}
    >
      {label}
    </button>
  );

  const canSubmit = mode === "address" ? Boolean(address.trim()) : Boolean(code.trim());

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2 text-sm">
        {tab("paste", "Paste source")}
        {tab("upload", "Upload .sol file")}
        {tab("address", "Contract address")}
        {mode === "paste" && (
          <button
            type="button"
            onClick={() => setCode(SAMPLE_CONTRACT)}
            className="ml-auto rounded-md px-3 py-1.5 text-slate-400 hover:text-accent"
          >
            Load sample (vulnerable)
          </button>
        )}
      </div>

      {mode === "upload" && (
        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-panel p-8 text-center text-sm text-slate-400 transition hover:border-accent">
          <span className="font-medium text-slate-200">Choose a Solidity file</span>
          <span>Up to {MAX_UPLOAD_BYTES / 1000} KB, extension .sol. It is read in your browser and shown before analysis.</span>
          <input
            type="file"
            accept=".sol,text/plain"
            className="sr-only"
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
        </label>
      )}
      {fileError && <p role="alert" className="text-sm text-danger">{fileError}</p>}
      {fileInfo && <p className="text-sm text-ok">{fileInfo}</p>}

      {mode === "address" ? (
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="0x..."
          spellCheck={false}
          aria-label="Contract address"
          className="w-full rounded-lg border border-border bg-panel p-4 font-mono text-sm text-slate-100 outline-none focus:border-accent"
        />
      ) : (
        <textarea
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Paste Solidity source code here..."
          spellCheck={false}
          aria-label="Solidity source"
          className="h-80 w-full resize-y rounded-lg border border-border bg-panel p-4 font-mono text-sm text-slate-100 outline-none focus:border-accent"
        />
      )}

      <button
        type="submit"
        disabled={busy || !canSubmit}
        className="self-start rounded-md bg-accent px-5 py-2.5 font-medium text-bg transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {busy ? "Analyzing..." : "Run hybrid analysis"}
      </button>
    </form>
  );
}
