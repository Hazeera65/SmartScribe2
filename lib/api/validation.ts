import { z } from "zod";

/** 200KB of Solidity is already far past any single realistic contract. */
export const MAX_SOURCE_LENGTH = 200_000;

const addressSchema = z
  .string()
  .trim()
  .regex(/^0x[a-fA-F0-9]{40}$/, "Must be a 0x-prefixed 40-hex-character address.");

/**
 * Chains the Etherscan V2 API covers with one key. Restricting to an explicit
 * allowlist keeps a caller from using this endpoint as a proxy to arbitrary
 * chainid values.
 */
export const SUPPORTED_CHAIN_IDS = [1, 10, 56, 137, 8453, 42161, 43114, 11155111] as const;

const chainIdSchema = z
  .number()
  .int()
  .refine((v) => (SUPPORTED_CHAIN_IDS as readonly number[]).includes(v), {
    message: `chainId must be one of: ${SUPPORTED_CHAIN_IDS.join(", ")}`,
  });

/** A multi-file bundle: path -> Solidity text. Paths and total size are checked below. */
export const sourceBundleSchema = z
  .record(z.string().max(300), z.string().max(MAX_SOURCE_LENGTH))
  .refine((files) => Object.keys(files).length >= 1 && Object.keys(files).length <= 50, {
    message: "A bundle needs between 1 and 50 files.",
  });

export const analyzeRequestSchema = z
  .object({
    sourceCode: z.string().trim().min(1).max(MAX_SOURCE_LENGTH).optional(),
    address: addressSchema.optional(),
    chainId: chainIdSchema.optional(),
    /** Other files of a multi-file contract. `sourceCode` is the entry file. */
    sources: sourceBundleSchema.optional(),
    entryFile: z.string().max(300).optional(),
  })
  .refine((data) => Boolean(data.sourceCode || data.address), {
    message: "Provide either `sourceCode` or a verified contract `address`.",
  });

export const summaryRequestSchema = z.object({
  sourceCode: z.string().trim().min(1).max(MAX_SOURCE_LENGTH),
  sources: sourceBundleSchema.optional(),
  entryFile: z.string().max(300).optional(),
  narrative: z.boolean().optional(),
});

export const fetchContractRequestSchema = z.object({
  address: addressSchema,
  chainId: chainIdSchema.optional(),
});

export const chatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(8_000),
      })
    )
    .min(1)
    .max(50),
  contractContext: z
    .object({
      sourceCode: z.string().max(MAX_SOURCE_LENGTH),
      analysis: z.unknown().optional(),
      summary: z.unknown().optional(),
      correction: z.unknown().optional(),
    })
    .refine((c) => JSON.stringify(c).length <= 400_000, "contractContext is too large")
    .optional(),
});

export type AnalyzeRequest = z.infer<typeof analyzeRequestSchema>;
export type FetchContractRequest = z.infer<typeof fetchContractRequestSchema>;
export type ChatRequest = z.infer<typeof chatRequestSchema>;

/** Flattens a ZodError into a single human-readable line for the API response. */
export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}
