import { z } from "zod";
import { api2Request } from "../client.js";
import { parseCreatedFile, resolveImageContentType } from "./images.js";
import { assertVideoSize, parseCreatedVideo, resolveVideoContentType } from "./videos.js";

// The hosted server cannot read the caller's files, so these hand back a one-time address
// and the caller sends the bytes there itself, without any Skool cookie.

const upload = {
  groupId: z.string().describe("The group UUID"),
  fileName: z.string().min(1).describe("File name to register on Skool"),
  contentLength: z.number().int().positive().describe("Exact size of the file in bytes"),
};

export const videoUploadStartTool = {
  name: "skool_video_upload_start",
  description:
    "Start a video upload (under 30GB). Returns the videoId and a one-time uploadUrl: PUT the file's bytes there from your own " +
    "computer with the returned headers. Then pass the videoId to skool_posts_create or skool_posts_comment.",
  inputSchema: {
    ...upload,
    contentType: z.string().optional().describe("Video MIME type (inferred from the extension if omitted)"),
    referenceType: z.enum(["post", "comment"]).default("post").describe("What the video will be attached to"),
  },
  async handler(args: { groupId: string; fileName: string; contentLength: number; contentType?: string; referenceType: string }) {
    const contentType = resolveVideoContentType(args.fileName, args.contentType);
    assertVideoSize(args.contentLength);
    const { videoId, uploadUrl } = parseCreatedVideo(
      await api2Request("/videos", {
        method: "POST",
        body: {
          group_id: args.groupId,
          file_name: args.fileName,
          content_type: contentType,
          content_length: args.contentLength,
          reference_type: args.referenceType,
        },
      }),
    );
    const headers = { "Content-Type": contentType, "Content-Length": String(args.contentLength) };
    return JSON.stringify({ videoId, method: "PUT", uploadUrl, headers }, null, 2);
  },
};

export const fileUploadStartTool = {
  name: "skool_file_upload_start",
  description:
    "Start a file or image upload. Returns the fileId and a one-time uploadUrl: PUT the file's bytes there from your own " +
    "computer with the returned headers. Then pass the fileId in skool_posts_create attachmentIds.",
  inputSchema: {
    ...upload,
    contentType: z.string().optional().describe("MIME type. Required unless the file is a .png, .jpg, .jpeg, .gif or .webp image"),
  },
  async handler(args: { groupId: string; fileName: string; contentLength: number; contentType?: string }) {
    const contentType = args.contentType || resolveImageContentType(args.fileName);
    const created = parseCreatedFile(
      await api2Request("/files", {
        method: "POST",
        body: {
          file_name: args.fileName,
          content_type: contentType,
          content_length: args.contentLength,
          content_disposition: "",
          ref: "",
          owner_id: args.groupId,
          large_thumbnail: false,
        },
      }),
    );
    const headers: Record<string, string> = {
      "Content-Type": created.contentType || contentType,
      "Content-Length": String(args.contentLength),
      ...(created.acl ? { "x-amz-acl": created.acl } : {}),
    };
    return JSON.stringify({ fileId: created.fileId, method: "PUT", uploadUrl: created.writeUrl, headers }, null, 2);
  },
};
