"""Decode the actual multipart request in the offline Discord transports."""

import json
from email import policy
from email.parser import BytesParser
from typing import Any

import httpx
from shittim_chest.adapters.discord.announcements import announcement_banner


def uploaded_announcement(request: httpx.Request) -> dict[str, Any]:
    header = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode()
    form = BytesParser(policy=policy.default).parsebytes(header + request.content)
    metadata, image = form.iter_parts()
    assert metadata.get_param("name", header="content-disposition") == "payload_json"
    assert image.get_param("name", header="content-disposition") == "files[0]"
    assert image.get_filename() == "shittim-notice.png"
    assert image.get_content_type() == "image/png"
    assert image.get_content() == announcement_banner()
    body = json.loads(metadata.get_content())
    (attachment,) = body["attachments"]
    assert attachment["id"] == 0 and attachment["filename"] == image.get_filename()
    attachment.update(id="42", size=len(image.get_content()), content_type=image.get_content_type())
    return body
