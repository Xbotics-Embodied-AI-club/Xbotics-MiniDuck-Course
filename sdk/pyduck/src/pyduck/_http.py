"""板上 HTTP 接口（0.14.1 起统一 80 口，自动兼容 ≤0.14.0 的 83/84/85 旧端口）薄封装。

统一把 HTTP >= 400 的中文 ``message`` 转为 :class:`DuckCommandError`。
向新固件（80 口）发请求若收到 404 且非显式 JSON 业务错误，会自动回退到旧固件端口
（``LEGACY_WEB_PORTS``：files→83 / debug→84 / sound→85）并缓存到当前 ``Duck`` 实例，
避免单端口收口后破坏旧固件设备升级与日常调用。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import requests

from .errors import DuckCommandError

if TYPE_CHECKING:
    from . import Duck


def url(duck: Duck, page: str, path: str, *, port_override: int | None = None) -> str:
    base = getattr(duck, "_http_base_url", None)
    if base:
        return f"{base}{path}"
    port = duck.web_ports[page] if port_override is None else port_override
    return f"http://{duck.host}:{port}{path}"


def _fallback_port(duck: Duck, page: str) -> int | None:
    """真机且未自定义 web_ports 时，若当前端口与旧版分端口不同，返回旧版端口供 404 回退。"""
    if getattr(duck, "_http_base_url", None):
        return None
    if getattr(duck, "_custom_web_ports", False):
        return None
    legacy_map = getattr(duck, "_legacy_web_ports", None) or {}
    legacy = legacy_map.get(page)
    if legacy is not None and legacy != duck.web_ports.get(page):
        return legacy
    return None


def _merged_headers(duck: Duck, headers: dict | None = None) -> dict[str, str] | None:
    base_headers = getattr(duck, "_http_headers", None)
    if not base_headers and not headers:
        return None
    merged: dict[str, str] = {}
    if base_headers:
        merged.update(base_headers)
    if headers:
        merged.update(headers)
    return merged


def _proxies_for(duck: Duck) -> Any:
    if duck.host in ("127.0.0.1", "localhost", "::1"):
        return {"http": None, "https": None}
    return None


def _json_or_text(response: requests.Response) -> dict[str, Any]:
    try:
        body = response.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


def _is_route_missing(response: requests.Response, body: dict[str, Any]) -> bool:
    """404 且非业务 JSON 拒绝（例如旧版 0.14.0 的 80 口回 text/plain `not found`）。"""
    return response.status_code == 404 and not body


def _raise_for(response: requests.Response, body: dict[str, Any]) -> None:
    if response.status_code < 400 and body.get("ok") is not False:
        return
    reason = body.get("message") or f"HTTP {response.status_code}: {response.text[:200]}"
    raise DuckCommandError(reason, status_code=response.status_code)


def get_json(duck: Duck, page: str, path: str, *, params: dict | None = None,
             timeout: float = 10.0) -> dict[str, Any]:
    headers = _merged_headers(duck)
    proxies = _proxies_for(duck)
    response = requests.get(
        url(duck, page, path), params=params,
        headers=headers, proxies=proxies, timeout=timeout,
    )
    body = _json_or_text(response)
    if _is_route_missing(response, body):
        legacy = _fallback_port(duck, page)
        if legacy is not None:
            try:
                alt = requests.get(
                    url(duck, page, path, port_override=legacy), params=params,
                    headers=headers, proxies=proxies, timeout=timeout,
                )
            except requests.RequestException:
                alt = None
            if alt is not None:
                response = alt
                body = _json_or_text(response)
                if response.status_code != 404:
                    duck.web_ports[page] = legacy
    _raise_for(response, body)
    return body


def post_json(duck: Duck, page: str, path: str, *, params: dict | None = None,
              data: bytes | None = None, headers: dict | None = None,
              timeout: float = 30.0) -> dict[str, Any]:
    req_headers = _merged_headers(duck, headers)
    proxies = _proxies_for(duck)
    response = requests.post(
        url(duck, page, path), params=params, data=data,
        headers=req_headers, proxies=proxies, timeout=timeout,
    )
    body = _json_or_text(response)
    if _is_route_missing(response, body):
        legacy = _fallback_port(duck, page)
        if legacy is not None:
            try:
                alt = requests.post(
                    url(duck, page, path, port_override=legacy), params=params, data=data,
                    headers=req_headers, proxies=proxies, timeout=timeout,
                )
            except requests.RequestException:
                alt = None
            if alt is not None:
                response = alt
                body = _json_or_text(response)
                if response.status_code != 404:
                    duck.web_ports[page] = legacy
    _raise_for(response, body)
    return body


def get_stream(duck: Duck, page: str, path: str, *, params: dict | None = None,
               timeout: float = 60.0) -> requests.Response:
    headers = _merged_headers(duck)
    proxies = _proxies_for(duck)
    response = requests.get(
        url(duck, page, path), params=params,
        headers=headers, proxies=proxies, timeout=timeout, stream=True,
    )
    if response.status_code == 404:
        legacy = _fallback_port(duck, page)
        if legacy is not None:
            try:
                alt = requests.get(
                    url(duck, page, path, port_override=legacy), params=params,
                    headers=headers, proxies=proxies, timeout=timeout, stream=True,
                )
            except requests.RequestException:
                alt = None
            if alt is not None:
                response.close()
                response = alt
                if response.status_code != 404:
                    duck.web_ports[page] = legacy
    if response.status_code >= 400:
        body = _json_or_text(response)
        reason = body.get("message") or f"HTTP {response.status_code}: {response.text[:200]}"
        response.close()
        raise DuckCommandError(reason, status_code=response.status_code)
    return response
