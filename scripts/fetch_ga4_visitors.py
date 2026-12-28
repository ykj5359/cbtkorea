# -*- coding: utf-8 -*-
"""fetch_ga4_visitors.py — GA4 Data API로 최근 14일 일별 활성 사용자를 받아 data/visitors.json 갱신.

필요 환경변수
  GA4_PROPERTY_ID : 숫자 속성 ID (예: 558151560)
  GA4_SA_KEY      : 서비스 계정 JSON 키 전체 내용 (GitHub Secret)
서비스 계정 이메일을 GA4 속성에 '뷰어'로 추가해야 데이터가 나옵니다.
의존성: pip install google-analytics-data
"""
import json, os, sys, datetime
from pathlib import Path

from google.oauth2 import service_account
from google.analytics.data_v1beta import BetaAnalyticsDataClient
from google.analytics.data_v1beta.types import DateRange, Dimension, Metric, RunReportRequest, OrderBy

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "visitors.json"

def main():
    prop = os.environ.get("GA4_PROPERTY_ID", "558151560").strip()
    key_json = os.environ.get("GA4_SA_KEY", "").strip()
    if not key_json:
        print("GA4_SA_KEY 비어 있음 — 건너뜀"); return 0
    creds = service_account.Credentials.from_service_account_info(
        json.loads(key_json), scopes=["https://www.googleapis.com/auth/analytics.readonly"])
    client = BetaAnalyticsDataClient(credentials=creds)
    req = RunReportRequest(
        property=f"properties/{prop}",
        dimensions=[Dimension(name="date")],
        metrics=[Metric(name="activeUsers"), Metric(name="screenPageViews")],
        date_ranges=[DateRange(start_date="14daysAgo", end_date="yesterday")],
        order_bys=[OrderBy(dimension=OrderBy.DimensionOrderBy(dimension_name="date"))],
    )
    resp = client.run_report(req)
    days = []
    for row in resp.rows:
        d = row.dimension_values[0].value  # YYYYMMDD
        days.append({
            "date": f"{d[:4]}-{d[4:6]}-{d[6:]}",
            "users": int(row.metric_values[0].value),
            "views": int(row.metric_values[1].value),
        })
    if not days:
        print("행 없음 — 기존 파일 유지"); return 0
    kst = datetime.timezone(datetime.timedelta(hours=9))
    data = {
        "source": "Google Analytics 4 (G-C6X67SNW5B)",
        "metric": "activeUsers",
        "updated": datetime.datetime.now(kst).isoformat(timespec="seconds"),
        "note": "GA4 집계는 보통 하루 정도 늦게 확정됩니다. 마지막 날짜 이후는 아직 집계 전입니다.",
        "days": days,
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"updated {OUT} ({len(days)} days, last={days[-1]})")
    return 0

if __name__ == "__main__":
    sys.exit(main())
