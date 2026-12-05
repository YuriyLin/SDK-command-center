import sys

import uvicorn

from .config import load_settings
from .main import create_app


def main() -> None:
    settings = load_settings()
    if settings.server.host not in ("127.0.0.1", "localhost", "::1"):
        print("警告：server.host 不是本機位址，任何能連到這台電腦的人都可能派工。", file=sys.stderr)
    if not settings.token:
        print("警告：沒有設定 CC_TOKEN（.env），API 目前不需要驗證。", file=sys.stderr)
    uvicorn.run(create_app(settings), host=settings.server.host, port=settings.server.port)


if __name__ == "__main__":
    main()
