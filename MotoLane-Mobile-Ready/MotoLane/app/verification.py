import io
import re
import secrets
from datetime import timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError

from .auth import admin, customer, database
from .db import audit, now, stamp, transaction
from .schemas import Review

router = APIRouter(prefix="/api", tags=["Identity verification"])
PROOF_COLUMNS = """user_id,licence_hint,status,phrase,submitted_at,reviewed_at,notes"""
IMAGE_LIMIT = 4 * 1024 * 1024
VIDEO_LIMIT = 10 * 1024 * 1024


def verification_status(db, user_id):
    row = db.execute(f"SELECT {PROOF_COLUMNS} FROM verifications WHERE user_id=?", (user_id,)).fetchone()
    return row["status"] if row else "unverified"


def expired_proofs(db):
    one_week_ago = stamp(now() - timedelta(days=7))
    db.execute(
        """UPDATE verifications SET status='rejected',phrase=NULL,licence_image=NULL,video=NULL,
           video_type=NULL,reviewed_at=?,notes='Submission expired before review. Please submit again.'
           WHERE status='pending' AND submitted_at<?""",
        (stamp(now()), one_week_ago),
    )


@router.post("/verification/challenge")
def challenge(user=Depends(customer), db=Depends(database)):
    with transaction(db):
        expired_proofs(db)
        if verification_status(db, user["id"]) in {"approved", "pending"}:
            raise HTTPException(409, "You already have an approved or pending submission.")
        token = secrets.token_urlsafe(24)
        phrase = f"{secrets.randbelow(10000):04d}"
        expires_at = stamp(now() + timedelta(minutes=5))
        db.execute(
            """INSERT INTO challenges(user_id,token,phrase,expires_at) VALUES(?,?,?,?)
               ON CONFLICT(user_id) DO UPDATE SET token=excluded.token,phrase=excluded.phrase,
               expires_at=excluded.expires_at""",
            (user["id"], token, phrase, expires_at),
        )
        return {"token": token, "phrase": phrase, "expires_at": expires_at}


def normalized_image(image_bytes):
    try:
        with Image.open(io.BytesIO(image_bytes), formats=["JPEG", "PNG"]) as raw:
            if raw.width < 40 or raw.height < 40 or raw.width * raw.height > 16_000_000:
                raise ValueError("image dimensions")
            image = ImageOps.exif_transpose(raw).convert("RGB")
            image.thumbnail((1800, 1800))
            output = io.BytesIO()
            image.save(output, format="JPEG", quality=88)
            return output.getvalue()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(422, "Upload a readable JPG or PNG licence image under 4 MB.") from None


@router.post("/verification", status_code=201)
def submit(
    licence_number: Annotated[str, Form(max_length=32)],
    challenge_token: Annotated[str, Form(min_length=24, max_length=80)],
    consent: Annotated[bool, Form()],
    licence: Annotated[UploadFile, File()],
    face: Annotated[UploadFile, File()],
    user=Depends(customer),
    db=Depends(database),
):
    number = re.sub(r"[ -]", "", licence_number.strip().upper())
    if not consent or not re.fullmatch(r"[A-Z0-9]{6,20}", number):
        raise HTTPException(422, "Enter a valid-format licence number and consent to review.")
    image_bytes = licence.file.read(IMAGE_LIMIT + 1)
    video = face.file.read(VIDEO_LIMIT + 1)
    video_type = (face.content_type or "").split(";")[0]
    valid_header = (video_type == "video/webm" and video.startswith(b"\x1a\x45\xdf\xa3")) or (
        video_type == "video/mp4" and video[4:8] == b"ftyp"
    )
    if not valid_header or not 1000 < len(video) <= VIDEO_LIMIT:
        raise HTTPException(422, "Capture a WebM or MP4 face clip under 10 MB.")
    if not image_bytes or len(image_bytes) > IMAGE_LIMIT:
        raise HTTPException(422, "Choose a licence image under 4 MB.")
    image = normalized_image(image_bytes)
    with transaction(db):
        if verification_status(db, user["id"]) in {"approved", "pending"}:
            raise HTTPException(409, "You already have an approved or pending submission.")
        row = db.execute(
            "SELECT * FROM challenges WHERE user_id=? AND token=? AND expires_at>?",
            (user["id"], challenge_token, stamp(now())),
        ).fetchone()
        if not row:
            raise HTTPException(409, "Start a new face verification challenge and try again.")
        db.execute(
            """INSERT INTO verifications(user_id,licence_hint,status,phrase,licence_image,video,video_type,submitted_at)
               VALUES(?,?,'pending',?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET
               licence_hint=excluded.licence_hint,status='pending',phrase=excluded.phrase,
               licence_image=excluded.licence_image,video=excluded.video,video_type=excluded.video_type,
               submitted_at=excluded.submitted_at,reviewed_at=NULL,reviewed_by=NULL,notes=''""",
            (user["id"], number[-4:], row["phrase"], image, video, video_type, stamp(now())),
        )
        db.execute("DELETE FROM challenges WHERE user_id=?", (user["id"],))
    return {"status": "pending"}


@router.get("/admin/verifications")
def verifications(user=Depends(admin), db=Depends(database)):
    with transaction(db):
        expired_proofs(db)
        return [dict(r) for r in db.execute(
            """SELECT v.user_id,v.licence_hint,v.status,v.phrase,v.submitted_at,v.reviewed_at,v.notes,
                      u.name,u.email
               FROM verifications v JOIN users u ON u.id=v.user_id
               ORDER BY v.status='pending' DESC, v.submitted_at DESC""",
        )]


@router.get("/admin/verifications/{user_id}/{artifact}", response_class=Response)
def proof(user_id: int, artifact: Literal["licence", "face"], user=Depends(admin), db=Depends(database)):
    row = db.execute(
        """SELECT licence_image,video,video_type FROM verifications
           WHERE user_id=? AND status='pending' AND submitted_at>=?""",
        (user_id, stamp(now() - timedelta(days=7))),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Verification evidence is unavailable.")
    data, mime = (row["licence_image"], "image/jpeg") if artifact == "licence" else (row["video"], row["video_type"])
    return Response(
        data, media_type=mime, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.post("/admin/verifications/{user_id}/review")
def review(user_id: int, form: Review, user=Depends(admin), db=Depends(database)):
    if form.decision == "rejected" and not form.notes:
        raise HTTPException(422, "Give the rider a reason for rejecting the verification.")
    with transaction(db):
        updated = db.execute(
            """UPDATE verifications SET status=?,phrase=NULL,licence_image=NULL,video=NULL,video_type=NULL,
               reviewed_at=?,reviewed_by=?,notes=? WHERE user_id=? AND status='pending' AND submitted_at>=?""",
            (form.decision, stamp(now()), user["id"], form.notes, user_id, stamp(now() - timedelta(days=7))),
        ).rowcount
        if not updated:
            raise HTTPException(409, "There is no current submission to review.")
        audit(db, user, f"verification.{form.decision}", f"user #{user_id}")
    return {"status": form.decision}
