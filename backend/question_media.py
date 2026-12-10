import re
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path
from threading import BoundedSemaphore

from fastapi import HTTPException
from fastapi.responses import FileResponse, Response, StreamingResponse
from imageio_ffmpeg import get_ffmpeg_exe
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener
from python_multipart.exceptions import MultipartParseError
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser


MEDIA_ROUTE = "/api/question-media/"
CHUNK_SIZE = 64 * 1024
IMAGE_LIMIT = 8 * 1024 * 1024
VIDEO_LIMIT = 50 * 1024 * 1024
REQUEST_LIMIT = 5 * IMAGE_LIMIT + VIDEO_LIMIT + 256 * 1024
MAX_HEIF_PIXELS = 30_000_000
VIDEO_FORMATS = {"mov": "mov", "mp4": "mov", "webm": "matroska"}
IMAGE_FIELDS = {f"image_{number}" for number in range(1, 6)}
MEDIA_TYPES = {
    "jpg": "image/jpeg",
    "png": "image/png",
    "gif": "image/gif",
    "webp": "image/webp",
    "mp4": "video/mp4",
    "webm": "video/webm",
}
video_encoder = BoundedSemaphore(1)
register_heif_opener(thumbnails=False, depth_images=False, aux_images=False)


class UploadRequestTooLarge(MultiPartException):
    pass


class QuestionMultipartParser(MultiPartParser):
    def on_part_data(self, data, start, end):
        part = self._current_part
        if part.file is None and len(part.data) + end - start > 128 * 1024:
            raise UploadRequestTooLarge("The question text is too large.")
        super().on_part_data(data, start, end)


async def parse_question_upload(request):
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "multipart/form-data":
        raise HTTPException(415, "Choose files to upload with this question.")

    async def limited_stream():
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > REQUEST_LIMIT:
                raise UploadRequestTooLarge("The combined upload is too large.")
            yield chunk

    parser = QuestionMultipartParser(request.headers, limited_stream(), max_files=6, max_fields=1)
    try:
        return await parser.parse()
    except UploadRequestTooLarge as error:
        raise HTTPException(413, error.message) from error
    except MultiPartException as error:
        raise HTTPException(400, error.message) from error
    except MultipartParseError as error:
        raise HTTPException(400, "Could not read the selected files.") from error


def upload_fields(form):
    files = {}
    metadata = form.get("question")
    for field, value in form.multi_items():
        if field == "question" and isinstance(value, str):
            continue
        if field not in IMAGE_FIELDS and field != "video_url":
            raise HTTPException(400, "Unexpected upload field.")
        if field in files or not isinstance(value, UploadFile):
            raise HTTPException(400, "Choose one file per media field.")
        files[field] = value
    if not isinstance(metadata, str) or not files:
        raise HTTPException(400, "Include the question and at least one file.")
    return metadata, files


def media_directory(database_path):
    return Path(database_path).resolve().parent / ".uploads"


def detect_extension(header):
    if header.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if header.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return "webp"
    if len(header) >= 12 and header[4:8] == b"ftyp":
        brand = header[8:12]
        if brand in (b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1"):
            return "heif"
        if brand == b"qt  ":
            return "mov"
        return "mp4"
    if header.startswith(b"\x1a\x45\xdf\xa3"):
        return "webm"
    return None


def convert_heif(source, target):
    try:
        with Image.open(source, formats=["HEIF"]) as image:
            if image.width * image.height > MAX_HEIF_PIXELS:
                raise HTTPException(413, "Choose a picture with fewer than 30 megapixels.")
            image = ImageOps.exif_transpose(image)
            image.thumbnail((2400, 2400))
            image.convert("RGB").save(target, "JPEG", quality=88, optimize=True)
    except (ValueError, SyntaxError, EOFError, OSError, Image.DecompressionBombError) as error:
        raise HTTPException(415, "Could not read the selected HEIC picture.") from error


def convert_video(source, path, extension):
    if not video_encoder.acquire(blocking=False):
        raise HTTPException(503, "Another video is being prepared. Please try again shortly.")
    try:
        with tempfile.TemporaryDirectory() as work:
            input_path = Path(work) / ("video." + extension)
            with input_path.open("wb") as target:
                shutil.copyfileobj(source, target, CHUNK_SIZE)
            input_options = ["-enable_drefs", "0"] if VIDEO_FORMATS[extension] == "mov" else []
            subprocess.run(
                [
                    get_ffmpeg_exe(), "-nostdin", "-v", "error", "-y",
                    "-protocol_whitelist", "file", "-threads", "2",
                    "-f", VIDEO_FORMATS[extension], *input_options, "-i", str(input_path),
                    "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1",
                    "-filter_threads", "1", "-vf",
                    "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
                    "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-movflags", "+faststart", "-fs", str(VIDEO_LIMIT),
                    str(path),
                ],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                timeout=60, check=True,
            )
    except subprocess.TimeoutExpired as error:
        raise HTTPException(422, "This video took too long to prepare. Try a shorter clip.") from error
    except subprocess.CalledProcessError as error:
        raise HTTPException(415, "Could not read the selected video.") from error
    finally:
        video_encoder.release()
    if path.stat().st_size >= VIDEO_LIMIT:
        raise HTTPException(413, "The prepared video is too large. Try a shorter clip.")


def save_media(directory, upload, is_video, cleanup):
    limit = VIDEO_LIMIT if is_video else IMAGE_LIMIT
    kind = "video" if is_video else "picture"
    upload.file.seek(0, 2)
    size = upload.file.tell()
    upload.file.seek(0)
    if size > limit:
        raise HTTPException(413, f"Choose a {kind} under {limit // (1024 * 1024)} MB.")

    first = upload.file.read(CHUNK_SIZE)
    upload.file.seek(0)
    extension = detect_extension(first)
    accepted = VIDEO_FORMATS if is_video else ("jpg", "png", "gif", "webp", "heif")
    if extension not in accepted:
        formats = "MP4, MOV or WebM" if is_video else "JPEG, HEIC, PNG, GIF or WebP"
        raise HTTPException(415, f"Choose a {formats} file.")

    directory.mkdir(exist_ok=True)
    saved_extension = "mp4" if is_video else "jpg" if extension == "heif" else extension
    filename = f"{uuid.uuid4().hex}.{saved_extension}"
    path = directory / filename
    with path.open("xb") as target:
        cleanup.callback(path.unlink, missing_ok=True)
        if extension == "heif":
            convert_heif(upload.file, target)
        elif not is_video:
            shutil.copyfileobj(upload.file, target, CHUNK_SIZE)
    if is_video:
        convert_video(upload.file, path, extension)
    return MEDIA_ROUTE + filename


def uploaded_video_url(value):
    return re.fullmatch(MEDIA_ROUTE + r"[0-9a-f]{32}\.(mp4|webm)", value) is not None


def read_range(value, size):
    match = re.fullmatch(r"bytes=([0-9]{0,20})-([0-9]{0,20})", value)
    if not match or size == 0:
        return None
    first, last = match.groups()
    if not first:
        suffix = int(last or 0)
        return (max(0, size - suffix), size - 1) if suffix else None
    start = int(first)
    end = min(int(last), size - 1) if last else size - 1
    return (start, end) if start <= end else None


def file_range(path, start, size):
    with path.open("rb") as source:
        source.seek(start)
        remaining = size
        while remaining:
            chunk = source.read(min(remaining, CHUNK_SIZE))
            if not chunk:
                return
            yield chunk
            remaining -= len(chunk)


def serve_media(directory, filename, request):
    match = re.fullmatch(r"[0-9a-f]{32}\.(jpg|png|gif|webp|mp4|webm)", filename)
    if not match:
        raise HTTPException(404, "Media not found")
    path = directory / filename
    if not path.is_file():
        raise HTTPException(404, "Media not found")
    mime = MEDIA_TYPES[match[1]]
    size = path.stat().st_size
    headers = {"Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff"}
    range_header = request.headers.get("range")
    if range_header:
        bounds = read_range(range_header, size)
        if not bounds:
            return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})
        start, end = bounds
        length = end - start + 1
        headers.update({"Content-Range": f"bytes {start}-{end}/{size}", "Content-Length": str(length)})
        if request.method == "HEAD":
            return Response(status_code=206, media_type=mime, headers=headers)
        return StreamingResponse(file_range(path, start, length), status_code=206, media_type=mime, headers=headers)
    if request.method == "HEAD":
        return Response(media_type=mime, headers={**headers, "Content-Length": str(size)})
    return FileResponse(path, media_type=mime, headers=headers)
