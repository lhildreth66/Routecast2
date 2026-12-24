from fastapi import FastAPI, APIRouter, HTTPException, Header, Request, status, Query, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, RedirectResponse
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
import os
import logging
from pathlib import Path
import re
import random
from pydantic import BaseModel, Field, ConfigDict, EmailStr
from typing import List, Optional, Dict, Any, Tuple, Callable, TypeVar, Set, Awaitable, Literal

T = TypeVar("T")
import uuid
import math
import hashlib
import time
import json
import contextlib
from io import BytesIO
from datetime import datetime, timedelta, timezone

import httpx
import polyline

# STRIPE DISABLED - Google Play submission - do not delete
# import stripe
from notifications.route_alerts import sample_route_points
import asyncio
from bridge_database import get_bridge_warnings, get_bridge_warnings_near_route
# Status-aware: returns (alerts, succeeded) so a swallowed Overpass failure/timeout/decode
# error can never be mistaken for a confirmed "zero restrictions found" result (see
# BRIDGE_CHECK_TRUST_SECONDS comment below for why the plain list-only variant is unsafe here).
from services.bridge_height_service import get_bridge_clearances_for_route_with_status as _get_bridge_clearances
from services import here_routing
import services.weather_exposure_service as weather_exposure
try:
    from services.auth_service import verify_token as _verify_token, get_user_by_id as _get_user_by_id
except ImportError:
    _verify_token = None
    _get_user_by_id = None
from providers import get_providers
from billing import billing_verifier, VerificationRequest, VerificationResponse
from common.premium_gate import require_premium
from common.features import SOLAR_FORECAST, PROPANE_USAGE, WATER_BUDGET, WIND_SHELTER, ROAD_SIM, CAMPSITE_INDEX, CELL_STARLINK, CLAIM_LOG, TRUCK_PARKING, TRUCK_RESTRICTIONS
from road_passability_service import RoadPassabilityService
from solar_forecast_service import SolarForecastService
from campsite_index_service import SiteFactors, Weights, score as campsite_score
from propane_usage_service import PropaneUsageService
from water_budget_service import WaterBudgetService
from wind_shelter_service import WindShelterService, Ridge
from connectivity_prediction_service import predict_cell_signal_at_location, cell_bars_probability, obstruction_risk
from claim_log_service import HazardEvent as ClaimHazardEvent, WeatherSnapshot as ClaimWeatherSnapshot, build_claim_log
from claim_log_pdf import export_claim_log_to_pdf
from notifications import NotificationService, ExpoPushClient, router as notifications_router, get_route_alert_service
from notifications.smart_delay import SmartDelayOptimizer
from common.features import SMART_DELAY_ALERTS
from radar_alerts import radar_router  # Weather radar & alerts integration
from services.email_service import send_test_email, send_contact_email, EmailDeliveryError
# Allow import both as package (backend.server) and module (server)
try:
    from backend.routers.push import router as push_router
except ModuleNotFoundError:
    from routers.push import router as push_router

auth_router = None
try:
    from backend.routers.auth import router as auth_router
except ModuleNotFoundError:
    try:
        from routers.auth import router as auth_router  # fallback when running as module
    except ModuleNotFoundError as e:
        logging.getLogger(__name__).error(f"Failed to import auth_router from both package and module: {e}")
        auth_router = None

subscription_router = None
try:
    from backend.routers.subscription import router as subscription_router
except ModuleNotFoundError:
    try:
        from routers.subscription import router as subscription_router
    except ModuleNotFoundError as e:
        logging.getLogger(__name__).error(f"Failed to import subscription_router from both package and module: {e}")
        subscription_router = None

admin_router = None
try:
    from backend.routers.admin import router as admin_router
except ModuleNotFoundError:
    try:
        from routers.admin import router as admin_router
    except ModuleNotFoundError as e:
        logging.getLogger(__name__).error(f"Failed to import admin_router: {e}")
        admin_router = None

# Google Gemini for chat
try:
    from google import genai
    CHAT_AVAILABLE = True
except ImportError:
    CHAT_AVAILABLE = False
    genai = None

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# Set up logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)
# Silence httpx/httpcore info logs to avoid leaking query params (e.g., access_token)
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

# MongoDB connection (optional for testing)
mongo_url = os.environ.get("MONGODB_URI") or os.environ.get('MONGO_URL')
db_name = os.environ.get('DB_NAME', 'routecast_test')
client = None
db = None

# Timing and cache defaults
TIMING_DEBUG = bool(int(os.environ.get("DEBUG_TIMINGS", "0") or 0))
CACHE_TTL_SECONDS = int(os.environ.get("ROUTE_CACHE_TTL", "900"))
OVERPASS_CACHE_TTL_SECONDS = int(os.environ.get("OVERPASS_CACHE_TTL", "600"))
NOAA_CACHE_TTL_SECONDS = int(os.environ.get("NOAA_CACHE_TTL", "600"))

# Simple in-memory caches with TTL (per-process)
_geocode_cache: Dict[str, Dict[str, Any]] = {}
_route_cache: Dict[str, Dict[str, Any]] = {}
_route_context_cache: Dict[str, Dict[str, Any]] = {}
_overpass_response_cache: Dict[str, Dict[str, Any]] = {}
_casino_places_cache: Dict[str, Dict[str, Any]] = {}  # 30-min TTL for casino Places results
CASINO_PLACES_CACHE_TTL = 1800  # 30 minutes
_noaa_weather_cache: Dict[str, Dict[str, Any]] = {}
_noaa_alerts_cache: Dict[str, Dict[str, Any]] = {}
_contact_rate_limits: Dict[str, List[float]] = {}

# Track NOAA cache behavior for one-run diagnostics
_noaa_cache_stats = {
    "weather_hits": 0,
    "weather_misses": 0,
    "alerts_hits": 0,
    "alerts_misses": 0,
    "nws_http_calls": 0,
}

OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
    "https://z.overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]


def _cache_enabled() -> bool:
    # Disable caches under pytest to avoid cross-test leakage
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return False
    return os.environ.get("ROUTE_CACHE_ENABLED", "1").lower() not in {"0", "false", "no", "off"}


def _cache_get(cache: Dict[str, Dict[str, Any]], key: str):
    if not _cache_enabled():
        return None
    entry = cache.get(key)
    if not entry:
        return None
    if entry.get("expires", 0) < time.time():
        cache.pop(key, None)
        return None
    return entry.get("value")


def _cache_set(cache: Dict[str, Dict[str, Any]], key: str, value: Any, ttl: int = CACHE_TTL_SECONDS):
    if not _cache_enabled():
        return
    cache[key] = {"value": value, "expires": time.time() + ttl}


def _snapshot_noaa_cache_stats() -> Dict[str, int]:
    """Return a shallow copy of NOAA cache stats for delta calculations."""
    return dict(_noaa_cache_stats)


def _bucket_coord(value: float, grid: float = 0.25) -> float:
    """Snap coordinate to a simple grid to improve cache hit rate."""
    return round(value / grid) * grid


def _check_contact_rate_limit(ip: str, limit: int = 5, window_seconds: int = 3600):
    now = time.time()
    timestamps = _contact_rate_limits.get(ip, [])
    # prune old entries
    timestamps = [ts for ts in timestamps if now - ts < window_seconds]
    if len(timestamps) >= limit:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Too many requests. Please try again later.")
    timestamps.append(now)
    _contact_rate_limits[ip] = timestamps


async def cached_geocode(location: str) -> Optional[Dict[str, float]]:
    key = location.strip().lower()
    cached = _cache_get(_geocode_cache, key)
    if cached:
        return cached
    result = await geocode_location(location)
    if result:
        _cache_set(_geocode_cache, key, result)
    return result


def _route_cache_key(origin: Dict, dest: Dict, stops: List[Dict], options: Dict[str, Any]) -> str:
    payload = {
        "origin": origin,
        "dest": dest,
        "stops": stops,
        "options": options,
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode("utf-8")).hexdigest()


async def tall_vehicle_route(request, origin_coords: Dict, dest_coords: Dict, stop_coords: List[Dict]) -> Optional[Dict]:
    """A HERE route planned around the vehicle's height, or None when HERE could not provide one."""
    options = {
        "height_ft": request.vehicle_height_ft,
        # The height toggle alone, without Trucker Mode, does not make a car a truck.
        "vehicle_type": request.vehicle_type if request.trucker_mode or request.vehicle_type == "semi" else "rv",
        "weight_lbs": request.vehicle_weight_lbs,
        "length_ft": request.vehicle_length_ft, "avoid_highways": bool(request.avoid_highways), "avoid_tolls": bool(request.avoid_tolls),
        "alternatives": 2 if SMART_REROUTE_ENABLED else 0,
    }
    key = _route_cache_key(origin_coords, dest_coords, stop_coords, {"provider": "here", **options})
    cached = _cache_get(_route_cache, key)
    if cached:
        return cached
    try:
        result = await here_routing.height_aware_route(origin_coords, dest_coords, stop_coords, **options)
    except here_routing.HereUnavailable as exc:
        logger.warning("here_route_unavailable reason=%s", exc)
        return None
    _cache_set(_route_cache, key, result)
    return result


async def cached_route(origin_coords: Dict, dest_coords: Dict, stop_coords: List[Dict], routing_options: Dict[str, Any]) -> Optional[Dict]:
    key = _route_cache_key(origin_coords, dest_coords, stop_coords or [], routing_options or {})
    cached = _cache_get(_route_cache, key)
    if cached:
        return cached
    result = await get_mapbox_route(origin_coords, dest_coords, stop_coords if stop_coords else None, routing_options or None)
    if result:
        _cache_set(_route_cache, key, result)
    return result


def cache_route_context(route_id: str, context: Dict[str, Any], ttl: int = CACHE_TTL_SECONDS):
    """Store route context in memory and schedule MongoDB write for cross-instance persistence."""
    _cache_set(_route_context_cache, route_id, context, ttl)
    if db is not None:
        import asyncio
        async def _store():
            try:
                expires_at = datetime.now(timezone.utc) + timedelta(seconds=ttl)
                await db.route_contexts.replace_one(
                    {"route_id": route_id},
                    {"route_id": route_id, "context": context, "expires_at": expires_at},
                    upsert=True,
                )
            except Exception as e:
                logger.warning(f"[route_context] MongoDB store failed: {e}")
        try:
            loop = asyncio.get_event_loop()
            if loop.is_running():
                asyncio.ensure_future(_store())
        except Exception:
            pass


def get_route_context(route_id: str) -> Optional[Dict[str, Any]]:
    return _cache_get(_route_context_cache, route_id)


async def get_route_context_async(route_id: str) -> Optional[Dict[str, Any]]:
    """Check in-memory first, then fall back to MongoDB for cross-instance reliability."""
    result = _cache_get(_route_context_cache, route_id)
    if result:
        return result
    if db is not None:
        try:
            doc = await db.route_contexts.find_one(
                {"route_id": route_id, "expires_at": {"$gt": datetime.now(timezone.utc)}}
            )
            if doc:
                context = doc.get("context")
                _cache_set(_route_context_cache, route_id, context)
                return context
        except Exception as e:
            logger.warning(f"[route_context] MongoDB fetch failed: {e}")
    return None

# We'll connect on app startup instead of during module import
async def connect_to_mongo():
    global client, db
    try:
        url_source = "MONGODB_URI" if os.environ.get("MONGODB_URI") else "MONGO_URL" if os.environ.get("MONGO_URL") else None
        if not mongo_url or not url_source:
            logger.warning("Mongo URL not configured (MONGODB_URI/MONGO_URL); database features disabled")
            client = None
            db = None
            return False

        logger.info("Initializing MongoDB client db=%s via %s", db_name, url_source)
        temp_client = AsyncIOMotorClient(mongo_url, serverSelectionTimeoutMS=5000)
        await temp_client.admin.command('ping')
        client = temp_client
        db = client[db_name]
        logger.info("MongoDB connection successful")
        return True
    except Exception as e:
        logger.warning(f"MongoDB connection failed: {e}. Running without database.")
        client = None
        db = None
        return False

# API Keys
MAPBOX_ACCESS_TOKEN = os.environ.get('MAPBOX_ACCESS_TOKEN', '')
ROUTECAST_MODE = os.environ.get('ROUTECAST_MODE', 'prod').lower()
GEMINI_MODEL = os.environ.get('GEMINI_MODEL', 'gemini-1.5-flash')
GOOGLE_PLACES_API_KEY = os.environ.get("GOOGLE_PLACES_API_KEY", "")
# STRIPE DISABLED - Google Play submission - do not delete
"""
STRIPE_API_KEY = os.environ.get("STRIPE_API_KEY")
STRIPE_PRICE_MONTHLY = os.environ.get("STRIPE_PRICE_MONTHLY")
STRIPE_PRICE_YEARLY = os.environ.get("STRIPE_PRICE_YEARLY")

if STRIPE_API_KEY:
    stripe.api_key = STRIPE_API_KEY
"""
BUILD_SHA = os.environ.get("RENDER_GIT_COMMIT") or os.environ.get("BUILD_SHA") or "unknown"
BUILD_TIME = os.environ.get("BUILD_TIME") or datetime.utcnow().isoformat()
ALERT_DEBUG = bool(int(os.environ.get("ALERT_DEBUG", "0") or 0))
DEBUG_MODE = os.environ.get("DEBUG", "0").lower() in {"1", "true", "yes", "on"}


def _env_float(key: str, default: float) -> float:
    try:
        return float(os.environ.get(key, default))
    except Exception:
        return default


# Tunable hazard thresholds (env overrides)
HAZARD_CONFIG = {
    "wind_medium_mph": _env_float("HAZARD_WIND_MEDIUM_MPH", 26),
    "wind_high_mph": _env_float("HAZARD_WIND_HIGH_MPH", 31),
    "wind_extreme_mph": _env_float("HAZARD_WIND_EXTREME_MPH", 41),
    "ice_temp_f": _env_float("HAZARD_ICE_TEMP_F", 32),
    "slippery_temp_f": _env_float("HAZARD_SLIPPERY_TEMP_F", 36),
    "merge_gap_miles": _env_float("HAZARD_MERGE_GAP_MILES", 1.0),
    "default_span_miles": _env_float("HAZARD_DEFAULT_SPAN_MILES", 5.0),
    "max_alerts": int(_env_float("MAX_ALERTS_PER_ROUTE", 10)),
    "log_detail": int(_env_float("HAZARD_LOG_DETAIL", 0)),
}

RESAMPLE_MILES = _env_float("RESAMPLE_MILES", 50.0)
ALERTS_PER_WAYPOINT = 5
ALERTS_RETURN_LIMIT = 10
DEFAULT_ROUTE_SPEED_MPH = 55
MIN_STEPS_FOR_NATIVE = int(_env_float("MIN_STEPS_FOR_NATIVE", 30))

# Smart Weather Rerouting Phase 0/1 tunables (env overrides; Android-only feature rollout)
# Defaults OFF: Phase 1 (weather_reroute) stays disabled until the Android UI is built, tested,
# and explicitly approved for deployment. Phase 0 (route_alternatives) is unaffected by this flag.
SMART_REROUTE_ENABLED = os.environ.get("SMART_REROUTE_ENABLED", "0").lower() not in {"0", "false", "no", "off"}
# Primary route plus up to this many distinct corridors (Mapbox-native alternatives plus
# exclude=motorway/exclude=toll corridor-generation variants, deduplicated by real geometry).
ALT_ROUTE_MAX_ALTERNATES = 3
# Floor on sample spacing; the actual interval is computed per-route to spread samples evenly
# across the full trip length (see _alt_route_sample_interval), not a fixed 1-size-fits-all value.
ALT_ROUTE_MIN_SAMPLE_INTERVAL_MILES = _env_float("ALT_ROUTE_MIN_SAMPLE_INTERVAL_MILES", 10.0)
ALT_ROUTE_MAX_SAMPLE_POINTS = int(_env_float("ALT_ROUTE_MAX_SAMPLE_POINTS", 8))
ALT_ROUTE_EVAL_TIMEOUT_SECONDS = _env_float("ALT_ROUTE_EVAL_TIMEOUT_SECONDS", 8.0)
ALT_ROUTE_WAYPOINT_CONCURRENCY = int(_env_float("ALT_ROUTE_WAYPOINT_CONCURRENCY", 4))
# Minimum safety-score improvement (0-100 scale) an alternate must show before it is ever
# recommended; override via env without a code change/redeploy.
ALT_ROUTE_MIN_RISK_IMPROVEMENT = int(_env_float("ALT_ROUTE_MIN_RISK_IMPROVEMENT", 15))
# get_bridge_clearances_for_route_with_status() reports a real (alerts, succeeded) status now,
# so correctness no longer depends on elapsed time. This budget only bounds the wall-clock cost
# of a single alternate's bridge check inside the concurrent Phase 1 evaluation batch — a slow
# check that still legitimately succeeds is trusted; only succeeded=False is ever treated as
# unchecked/uncertain.
BRIDGE_CHECK_TRUST_SECONDS = _env_float("BRIDGE_CHECK_TRUST_SECONDS", 7.0)

HAZARD_SCHEMA_VERSION = 2

# Log hazard config once at startup for ops visibility
logger.info("hazard_config_resolved", extra={"hazard_config": HAZARD_CONFIG, "schema_version": HAZARD_SCHEMA_VERSION})

# Log Mapbox token presence without exposing the secret
if MAPBOX_ACCESS_TOKEN:
    logger.info("Mapbox token configured")
else:
    logger.error("MAPBOX_ACCESS_TOKEN is missing - Mapbox directions/geocoding will fail.")

if not GOOGLE_PLACES_API_KEY:
    logger.info("GOOGLE_PLACES_API_KEY not set (expected in local/test); Google Places endpoints will fall back or be stubbed.")


def require_mapbox_token():
    if MAPBOX_ACCESS_TOKEN or ROUTECAST_MODE in {"demo", "test"}:
        return
    logger.error("MAPBOX_ACCESS_TOKEN missing for Mapbox request")
    raise HTTPException(status_code=500, detail="MAPBOX_ACCESS_TOKEN not set on backend")


def _compute_bbox(points: List[Dict[str, float]]) -> Optional[Dict[str, float]]:
    if not points:
        return None
    lats = [p.get("lat") for p in points if p.get("lat") is not None]
    lons = [p.get("lon") for p in points if p.get("lon") is not None]
    if not lats or not lons:
        return None
    return {
        "min_lat": min(lats),
        "max_lat": max(lats),
        "min_lon": min(lons),
        "max_lon": max(lons),
    }

# NOAA API Headers
NOAA_USER_AGENT = os.environ.get('NOAA_USER_AGENT', 'Routecast/1.0 (contact@routecast.app)')
NOAA_HEADERS = {
    'User-Agent': NOAA_USER_AGENT,
    'Accept': 'application/geo+json'
}
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN")
DEBUG_ROUTE_ALERTS_KEY = os.environ.get("DEBUG_ROUTE_ALERTS_KEY")

# Create the main app
app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://routecastweather.com",
        "https://www.routecastweather.com",
        "https://api.routecastweather.com",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

# Create routers
api_router = APIRouter(prefix="/api")
geocode_router = APIRouter()

# Initialize notification service (for E1: Smart Departure & Hazard Alerts)
# Uses synchronous MongoDB client (not motor) for simplicity
_notification_service_instance = None

def get_notification_service() -> NotificationService:
    """Get or create NotificationService instance."""
    global _notification_service_instance
    if _notification_service_instance is None:
        from pymongo import MongoClient as SyncClient
        sync_client = SyncClient(mongo_url)
        sync_db = sync_client[os.environ['DB_NAME']]
        expo_client = ExpoPushClient()
        _notification_service_instance = NotificationService(sync_db, expo_client)
    return _notification_service_instance


def get_gemini_model() -> Tuple["genai.Client", str]:
    """Return a Gemini model client and model name using google.genai.

    Raises HTTP 500 if the SDK or key is missing.
    """
    if not CHAT_AVAILABLE or genai is None:
        logger.error("Gemini SDK not installed")
        raise HTTPException(status_code=500, detail="Gemini SDK not installed")

    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        logger.error("GEMINI_API_KEY is not set")
        raise HTTPException(status_code=500, detail="GEMINI_API_KEY is not set")

    client = genai.Client(api_key=api_key)
    model_name = os.environ.get("GEMINI_MODEL", GEMINI_MODEL)
    if not model_name.startswith("models/"):
        model_name = f"models/{model_name}"
    return client, model_name

# ==================== Models ====================

# Vehicle types for safety scoring
VEHICLE_TYPES = {
    "car": {"wind_sensitivity": 1.0, "ice_sensitivity": 1.0, "visibility_sensitivity": 1.0, "name": "Car/Sedan"},
    "suv": {"wind_sensitivity": 1.1, "ice_sensitivity": 0.9, "visibility_sensitivity": 1.0, "name": "SUV"},
    "truck": {"wind_sensitivity": 1.3, "ice_sensitivity": 0.85, "visibility_sensitivity": 1.0, "name": "Pickup Truck"},
    "semi": {"wind_sensitivity": 1.8, "ice_sensitivity": 1.2, "visibility_sensitivity": 1.3, "name": "Semi Truck"},
    "rv": {"wind_sensitivity": 1.7, "ice_sensitivity": 1.1, "visibility_sensitivity": 1.2, "name": "RV/Motorhome"},
    "motorcycle": {"wind_sensitivity": 2.0, "ice_sensitivity": 2.5, "visibility_sensitivity": 1.5, "name": "Motorcycle"},
    "trailer": {"wind_sensitivity": 1.6, "ice_sensitivity": 1.3, "visibility_sensitivity": 1.1, "name": "Vehicle + Trailer"},
}

# Road condition types
ROAD_CONDITIONS = {
    "dry": {"severity": 0, "color": "#22c55e", "icon": "✓", "label": "DRY"},
    "wet": {"severity": 1, "color": "#3b82f6", "icon": "💧", "label": "WET"},
    "slippery": {"severity": 2, "color": "#f59e0b", "icon": "⚠️", "label": "SLIPPERY"},
    "icy": {"severity": 3, "color": "#ef4444", "icon": "🧊", "label": "ICY"},
    "snow_covered": {"severity": 3, "color": "#93c5fd", "icon": "❄️", "label": "SNOW"},
    "flooded": {"severity": 4, "color": "#dc2626", "icon": "🌊", "label": "FLOOD WARNING"},
    "flood_watch": {"severity": 2, "color": "#f59e0b", "icon": "🌧️", "label": "FLOOD WATCH"},
    "flood_advisory": {"severity": 1, "color": "#60a5fa", "icon": "🌦️", "label": "FLOOD ADVISORY"},
    "low_visibility": {"severity": 2, "color": "#9ca3af", "icon": "🌫️", "label": "LOW VIS"},
    "dangerous_wind": {"severity": 3, "color": "#8b5cf6", "icon": "💨", "label": "HIGH WIND"},
    "out_of_coverage": {"severity": 0, "color": "#6b7280", "icon": "📡", "label": "OUT OF COVERAGE"},
}

class StopPoint(BaseModel):
    location: str
    type: str = "stop"  # stop, gas, food, rest

class RoadCondition(BaseModel):
    condition: str  # dry, wet, icy, snow_covered, flooded, low_visibility, dangerous_wind
    severity: int  # 0-4 (0=good, 4=dangerous)
    label: str
    icon: str
    color: str
    description: str
    recommendation: str

class TurnByTurnStep(BaseModel):
    instruction: str
    distance_miles: float
    duration_minutes: int
    road_name: str
    maneuver: str  # turn-left, turn-right, merge, etc.
    road_condition: Optional[RoadCondition] = None
    weather_at_step: Optional[str] = None
    temperature: Optional[int] = None
    has_alert: bool = False
    start_distance_miles: Optional[float] = None  # cumulative start distance along route
    end_distance_miles: Optional[float] = None  # cumulative end distance along route

class AlternateRoute(BaseModel):
    name: str
    distance_miles: float
    duration_minutes: int
    road_condition_summary: str
    safety_score: int
    recommendation: str
    avoids: List[str]  # What hazards this route avoids


class RouteGeometryOption(BaseModel):
    """Smart Weather Rerouting Phase 0: a candidate alternate route geometry from the directions provider."""
    index: int  # 1-based; the primary route stays in the existing top-level route_geometry/total_* fields
    route_geometry: str
    distance_miles: float
    duration_minutes: int
    # How this corridor was generated: "mapbox_alternative" (Mapbox's own alternatives=true),
    # "exclude_motorway", or "exclude_toll". Informational only; never surfaced as a safety claim.
    generation_method: str = "mapbox_alternative"


class HazardExposure(BaseModel):
    """Smart Weather Rerouting Phase 3: one NWS alert's real, measured exposure along a
    single candidate route (never a sampled-point guess)."""
    alert_id: str
    event: str
    severity: str
    exposure_miles: float = 0.0        # 0.0 for zone-only/uncertain alerts — never fabricated
    exposure_minutes: int = 0
    exposure_method: str = "polygon_intersection"  # "polygon_intersection" | "zone_only_uncertain"
    entry_mile: Optional[float] = None
    temporally_relevant: bool = True   # False only when onset/expires definitively don't overlap the route's crossing window
    shared_with_all_routes: bool = False  # True = present on every evaluated route (can't be avoided by rerouting)
    weight: float = 1.0  # severity_weight(...) used to compute this hazard's score contribution
    # Smart Weather Rerouting Phase 4 (additive, optional): raw NWS GeoJSON polygon for map
    # display, reusing geometry already fetched for scoring — no extra NWS requests. Always
    # None for exposure_method == "zone_only_uncertain" (never present a warning-zone overlap
    # as a confirmed on-route intersection) and for anything that fails GeoJSON validation.
    # Older clients that don't know this field simply ignore it (backward compatible).
    geometry: Optional[Dict[str, Any]] = None


class RouteWeatherRisk(BaseModel):
    """Smart Weather Rerouting Phase 1: independent weather/hazard risk evaluation for one candidate route."""
    route_index: int  # 0 = primary route, 1+ matches RouteGeometryOption.index
    distance_miles: float
    duration_minutes: int
    risk_score: int  # 0-100, higher = safer (same scale as SafetyScore.overall_score)
    risk_level: str  # low, moderate, high, extreme
    hazard_count: int = 0
    severe_weather: bool = False
    worst_road_condition: Optional[str] = None
    vehicle_restriction_checked: bool = True  # False when a required bridge/height check could not be completed
    vehicle_restriction_blocked: bool = False  # True when a known clearance conflict rules this route out
    uncertain: bool = False  # True when hazard data was incomplete; never claim this route is safer in that case
    uncertainty_reason: Optional[str] = None
    eta_adjusted: bool = False  # True if weather was matched to the waypoint's estimated arrival time
    forecast_horizon_limited: bool = False  # True if the closest available forecast was still >1hr from the ETA
    summary: str = ""
    # Smart Weather Rerouting Phase 3 (additive):
    hazard_exposures: List[HazardExposure] = []
    shared_exposure_miles: float = 0.0   # exposure to hazards present on EVERY evaluated route
    shared_exposure_minutes: int = 0
    unique_exposure_miles: float = 0.0   # exposure to hazards NOT present on every route (avoidable by rerouting)
    unique_exposure_minutes: int = 0
    raw_risk_penalty: float = 0.0        # UNCLAMPED penalty total — used when risk_score has saturated at 0 for
                                          # multiple routes, so meaningful differences aren't lost to the bounded scale
    coverage_gap_miles: Optional[float] = None  # largest gap between successfully-sampled weather points


class WeatherRerouteAssessment(BaseModel):
    """Smart Weather Rerouting Phase 1: comparative recommendation across the primary route and its alternates."""
    schema_version: int = 2
    routes: List[RouteWeatherRisk] = []
    recommended_route_index: Optional[int] = None  # None = keep the current/primary route
    reroute_recommended: bool = False
    message: str = "No safer alternate route found."
    uncertain: bool = False  # True when some routes could not be confidently evaluated
    # Smart Weather Rerouting Phase 3 (additive): explicit 3-way outcome, never inferred
    # from reroute_recommended + uncertain alone (those two booleans used to conflate
    # "evaluated fine, no better route" with "couldn't reliably compare at all").
    comparison_outcome: str = "no_lower_risk_found"  # "lower_risk_found" | "no_lower_risk_found" | "insufficient_evidence"


class RouteRequest(BaseModel):
    origin: str
    destination: str
    departure_time: Optional[str] = None  # ISO format datetime
    stops: Optional[List[StopPoint]] = []
    waypoints: Optional[List[Dict[str, Any]]] = None  # optional raw waypoints
    push_token: Optional[str] = None
    vehicle_type: Optional[str] = None  # car, suv, truck, semi, rv, motorcycle, trailer
    mode: Optional[str] = None  # standard, boondocker, truck
    trucker_mode: Optional[bool] = False  # Enable trucker-specific warnings
    bridge_height_alerts_enabled: Optional[bool] = False  # Explicit bridge-height toggle (default off)
    vehicle_height_ft: Optional[float] = None  # Vehicle height in feet for clearance warnings
    vehicle_weight_lbs: Optional[int] = None
    vehicle_length_ft: Optional[float] = None
    axle_count: Optional[int] = None
    hazmat: Optional[bool] = None
    avoid_highways: Optional[bool] = None
    avoid_tolls: Optional[bool] = None
    prefer_campgrounds: Optional[bool] = None

class HazardAlert(BaseModel):
    type: str  # wind, ice, visibility, rain, snow, etc.
    severity: str  # low, medium, high, extreme
    distance_miles: float
    eta_minutes: int
    message: str
    recommendation: str
    countdown_text: str  # "Heavy rain in 27 minutes"
    location_name: Optional[str] = None  # Name/description of the location where alert occurs
    event: Optional[str] = None
    headline: Optional[str] = None
    description: Optional[str] = None
    full_description: Optional[str] = None
    instruction: Optional[str] = None
    areaDesc: Optional[str] = None
    onset: Optional[str] = None
    expires: Optional[str] = None
    properties: Optional[Dict[str, Any]] = None
    road_name: Optional[str] = None
    span_miles: Optional[float] = None
    end_mile: Optional[float] = None
    alert_level: Optional[str] = None  # Watch | Warning | Advisory | Statement | Unknown
    driver_action: Optional[str] = None
    rationale: Optional[str] = None  # why this alert fired
    temp_f: Optional[float] = None
    wind_mph: Optional[int] = None
    wind_gust_mph: Optional[int] = None
    precip_type: Optional[str] = None
    precip_intensity: Optional[str] = None
    visibility: Optional[str] = None
    hazard_id: Optional[str] = None  # stable deterministic id for client diffing
    alert_id: Optional[str] = None  # NWS alert id for union cards
    id: Optional[str] = None  # alias for alert_id
    hazard_schema_version: int = HAZARD_SCHEMA_VERSION


class ConditionSegment(BaseModel):
    type: str
    category: str  # road or weather
    road_name: str
    start_mile: float
    end_mile: float
    span_miles: float
    eta_start_min: Optional[int] = None
    eta_end_min: Optional[int] = None
    conditions: Optional[str] = None
    rationale: Optional[str] = None
    driver_action: Optional[str] = None
    severity: Optional[str] = None

class RestStop(BaseModel):
    name: str
    type: str  # gas, food, rest_area
    lat: float
    lon: float
    distance_miles: float
    eta_minutes: int
    weather_at_arrival: Optional[str] = None
    temperature_at_arrival: Optional[int] = None
    recommendation: str  # "Good time to stop - rain clears"

class DepartureWindow(BaseModel):
    departure_time: str
    arrival_time: str
    safety_score: int
    hazard_count: int
    recommendation: str
    conditions_summary: str

class SafetyScore(BaseModel):
    overall_score: int  # 0-100
    risk_level: str  # low, moderate, high, extreme
    vehicle_type: str
    factors: List[str]  # List of contributing factors
    recommendations: List[str]

class Waypoint(BaseModel):
    lat: float
    lon: float
    name: Optional[str] = None
    distance_from_start: Optional[float] = None  # in miles
    eta_minutes: Optional[int] = None  # minutes from departure
    arrival_time: Optional[str] = None  # ISO format

class HourlyForecast(BaseModel):
    time: str
    temperature: int
    conditions: str
    wind_speed: str
    precipitation_chance: Optional[int] = None

class WeatherData(BaseModel):
    temperature: Optional[int] = None
    temperature_unit: Optional[str] = "F"
    wind_speed: Optional[str] = None
    wind_direction: Optional[str] = None
    conditions: Optional[str] = None
    icon: Optional[str] = None
    humidity: Optional[int] = None
    is_daytime: Optional[bool] = True
    sunrise: Optional[str] = None
    sunset: Optional[str] = None
    hourly_forecast: Optional[List[HourlyForecast]] = []

class WeatherAlert(BaseModel):
    id: str
    headline: str
    severity: str
    event: str
    description: str
    areas: Optional[str] = None
    onset: Optional[str] = None
    expires: Optional[str] = None
    effective: Optional[str] = None
    ends: Optional[str] = None
    instruction: Optional[str] = None
    summary: Optional[str] = None
    urgency: Optional[str] = None
    sent: Optional[str] = None
    issued: Optional[str] = None
    properties: Optional[Dict[str, Any]] = None
    # Smart Weather Rerouting Phase 3: raw NWS GeoJSON geometry (Polygon/MultiPolygon),
    # None for zone/county-only alerts. Rides along in the same response already being
    # fetched — capturing it costs zero additional NWS API calls.
    geometry: Optional[Dict[str, Any]] = None

class PackingSuggestion(BaseModel):
    item: str
    reason: str
    priority: str  # essential, recommended, optional

class WaypointWeather(BaseModel):
    waypoint: Waypoint
    weather: Optional[WeatherData] = None
    alerts: List[WeatherAlert] = []
    alerts_status: str = "ok"  # "ok" | "timeout" | "error" | "unavailable"
    error: Optional[str] = None

class RouteWeatherResponse(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    origin: str
    destination: str
    stops: List[StopPoint] = []
    departure_time: Optional[str] = None
    total_duration_minutes: Optional[int] = None
    total_distance_miles: Optional[float] = None
    route_geometry: str  # Encoded polyline
    waypoints: List[WaypointWeather]
    ai_summary: Optional[str] = None
    has_severe_weather: bool = False
    packing_suggestions: List[PackingSuggestion] = []
    weather_timeline: List[HourlyForecast] = []
    created_at: datetime = Field(default_factory=datetime.utcnow)
    is_favorite: bool = False
    # New fields for enhanced features
    safety_score: Optional[SafetyScore] = None
    hazard_alerts: List[HazardAlert] = []
    road_conditions: List[ConditionSegment] = []
    weather_conditions: List[ConditionSegment] = []
    rest_stops: List[RestStop] = []
    optimal_departure: Optional[DepartureWindow] = None
    trucker_warnings: List[str] = []
    vehicle_type: str = "car"
    # Bridge / low-clearance structured alerts (OSM Overpass)
    bridge_clearance_alerts: List[Dict[str, Any]] = []
    # The Android app waits for these two. Without them it can only ever say "Clearance not confirmed".
    bridge_alerts_enabled: bool = False   # a clearance check was asked for on this trip
    bridge_check_succeeded: bool = False  # the check itself finished; an empty list is still not proof of clearance
    # not_checked | unverified | no_known_restriction | restriction_detected. There is deliberately no "safe".
    clearance_status: str = "not_checked"
    routing_provider: str = "mapbox"      # "here" when the route was planned around the vehicle's height
    # Road conditions and navigation
    turn_by_turn: List[TurnByTurnStep] = []
    road_condition_summary: Optional[str] = None
    worst_road_condition: Optional[str] = None
    alternate_routes: List[AlternateRoute] = []
    reroute_recommended: bool = False
    reroute_reason: Optional[str] = None
    coverage_gaps_segments: int = 0
    coverage_gaps_miles: float = 0.0
    hazard_status: str = "ready"
    timings_ms: Optional[Dict[str, float]] = None
    # Smart Weather Rerouting Phase 0/1: additive, default-empty so older clients are unaffected
    route_alternatives: List[RouteGeometryOption] = []
    weather_reroute: Optional[WeatherRerouteAssessment] = None

class SavedRoute(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    origin: str
    destination: str
    stops: List[StopPoint] = []
    is_favorite: bool = False
    created_at: datetime = Field(default_factory=datetime.utcnow)


class HazardAlertsResponse(BaseModel):
    route_id: str
    hazard_alerts: List[HazardAlert]
    alerts: List[HazardAlert] = []
    weather_alert_cards: List[HazardAlert] = []
    road_conditions: List[ConditionSegment] = []
    weather_conditions: List[ConditionSegment] = []
    hazard_status: str = "ready"
    status: str = "ready"
    error: Optional[str] = None
    timings_ms: Optional[Dict[str, float]] = None
    debug_route_alerts: Optional[Dict[str, Any]] = None

class FavoriteRouteRequest(BaseModel):
    origin: str
    destination: str
    stops: Optional[List[StopPoint]] = []
    name: Optional[str] = None

class SubscriptionRequest(BaseModel):
    """Stub request for subscription validation"""
    subscription_id: str
    purchase_token: Optional[str] = None

class SubscriptionResponse(BaseModel):
    """Response for subscription validation"""
    is_valid: bool
    subscription_id: str
    message: str


class SubscriptionCheckoutRequest(BaseModel):
    """Request payload for Stripe Checkout session creation"""

    plan: Literal["monthly", "yearly"] = "monthly"  # default to monthly
    origin_url: Optional[str] = None


class SubscriptionCheckoutResponse(BaseModel):
    """Response containing the Stripe Checkout URL"""

    checkout_url: str
    session_id: str

class RoadPassabilityRequest(BaseModel):
    """Request for road passability assessment (Premium feature)"""
    precip_72h: float  # Precipitation in last 72h (mm)
    slope_pct: float   # Road grade percentage
    min_temp_f: float  # Minimum temperature (°F)
    soil_type: str     # Soil type: clay, sand, rocky, loam
    subscription_id: Optional[str] = None  # For premium gating

class RoadPassabilityResponse(BaseModel):
    """Response for road passability assessment"""
    passability_score: float  # 0-100
    condition_assessment: str  # Excellent, Good, Fair, Poor, Impassable
    advisory: str
    min_clearance_cm: float
    recommended_vehicle_type: str  # sedan, suv, 4x4
    needs_four_x_four: bool
    risks: Dict[str, bool]  # mud_risk, ice_risk, deep_rut_risk, high_clearance_recommended, four_x_four_recommended
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

class SolarForecastRequest(BaseModel):
    """Request for solar energy forecast (Premium feature)"""
    lat: float  # Latitude (-90 to 90)
    lon: float  # Longitude (-180 to 180)
    date_range: List[str]  # ISO format dates (e.g., ["2026-01-20", "2026-01-21"])
    panel_watts: float  # Solar panel capacity in watts (>0)
    shade_pct: float  # Average shade percentage (0-100)
    cloud_cover: List[float]  # Cloud cover percentages per date (0-100)
    subscription_id: Optional[str] = None  # For premium gating

class SolarForecastResponse(BaseModel):
    """Response for solar energy forecast"""
    daily_wh: Optional[List[float]] = None  # Wh/day for each date
    dates: Optional[List[str]] = None
    panel_watts: Optional[float] = None
    shade_pct: Optional[float] = None
    advisory: Optional[str] = None
    peak_sun_hours: Optional[float] = None  # Clear-sky PSH derived from daily_wh[0]/panel_watts
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

class PropaneUsageRequest(BaseModel):
    """Request for propane consumption estimate (Premium feature)"""
    furnace_btu: int  # Furnace BTU capacity (e.g., 20000, 30000)
    duty_cycle_pct: float  # Percentage furnace runs (0-100, will be clamped)
    nights_temp_f: List[int]  # Nightly low temperatures in Fahrenheit
    people: int = 2  # Number of people in RV (default: 2)
    subscription_id: Optional[str] = None  # For premium gating

class PropaneUsageResponse(BaseModel):
    """Response for propane consumption estimate"""
    daily_lbs: Optional[List[float]] = None  # lbs propane per day
    nights_temp_f: Optional[List[int]] = None  # Echo of input temperatures
    furnace_btu: Optional[int] = None
    duty_cycle_pct: Optional[float] = None
    people: Optional[int] = None
    advisory: Optional[str] = None  # Human-readable summary
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

class WaterBudgetRequest(BaseModel):
    """Request for water budget estimation (Premium feature)"""
    fresh_gal: int  # Capacity of fresh water tank in gallons
    gray_gal: int   # Capacity of gray water tank in gallons
    black_gal: int  # Capacity of black water tank in gallons
    people: int = 2  # Number of people in RV (default: 2)
    showers_per_week: float = 2  # Number of showers per week (default: 2)
    hot_days: bool = False  # Whether it's hot weather (affects usage)
    subscription_id: Optional[str] = None  # For premium gating

class WaterBudgetResponse(BaseModel):
    """Response for water budget estimation"""
    days_remaining: Optional[int] = None  # Days until first tank runs out
    limiting_factor: Optional[str] = None  # Which tank limits trip: fresh/gray/black
    daily_fresh_gal: Optional[float] = None  # Daily fresh water usage
    daily_gray_gal: Optional[float] = None   # Daily gray water usage
    daily_black_gal: Optional[float] = None  # Daily black water usage
    advisory: Optional[str] = None  # Human-readable summary
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

class SunPathSlotResponse(BaseModel):
    """Single hourly sunlight slot from solar path"""
    hour: int
    sun_elevation_deg: float
    usable_sunlight_fraction: float
    time_label: str

class TerrainShadeRequest(BaseModel):
    """Request for solar path and shade calculation"""
    latitude: float
    longitude: float
    date: str  # ISO format: YYYY-MM-DD
    tree_canopy_pct: int = 0  # Tree coverage (0-100%)
    horizon_obstruction_deg: int = 0  # Horizon blocking (0-90°)
    subscription_id: Optional[str] = None

class TerrainShadeResponse(BaseModel):
    """Response for solar path and shade data"""
    sun_path_slots: Optional[List[SunPathSlotResponse]] = None
    shade_factor: Optional[float] = None  # 0.0-1.0 (fraction blocked)
    exposure_hours: Optional[float] = None  # Effective sunlight hours after shade
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

class WindShelterRidgeRequest(BaseModel):
    """Single ridge for wind shelter consideration"""
    bearing_deg: int
    strength: str  # "low", "med", "high"
    name: Optional[str] = None

class WindShelterRequest(BaseModel):
    """Request for wind shelter orientation recommendation"""
    predominant_dir_deg: int  # Wind direction (0-360°)
    gust_mph: int  # Peak wind gust speed
    local_ridges: Optional[List[WindShelterRidgeRequest]] = None
    subscription_id: Optional[str] = None

class WindShelterResponse(BaseModel):
    """Response for wind shelter recommendation"""
    recommended_bearing_deg: Optional[int] = None
    rationale_text: Optional[str] = None
    risk_level: Optional[str] = None  # "low", "medium", "high"
    shelter_available: Optional[bool] = None
    estimated_wind_reduction_pct: Optional[int] = None
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

# ----- A6: Road Passability Models -----
class RoadPassabilityRequest(BaseModel):
    precip72hIn: float
    slopePct: float
    minTempF: int
    soilType: str
    subscription_id: Optional[str] = None

class RoadPassabilityResponse(BaseModel):
    score: Optional[int] = None
    mud_risk: Optional[bool] = None
    ice_risk: Optional[bool] = None
    clearance_need: Optional[str] = None  # "low"|"medium"|"high"
    four_by_four_recommended: Optional[bool] = None
    reasons: Optional[List[str]] = None
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

# ----- A7: Connectivity Prediction Models -----
class ConnectivityCellRequest(BaseModel):
    carrier: str  # "verizon", "att", "tmobile", "unknown"
    # New GPS-based approach
    lat: Optional[float] = None
    lon: Optional[float] = None
    # Legacy manual input (optional, for backward compatibility)
    towerDistanceKm: Optional[float] = None
    terrainObstructionPct: Optional[int] = None
    subscription_id: Optional[str] = None

class ConnectivityCellResponse(BaseModel):
    carrier: Optional[str] = None
    probability: Optional[float] = None
    bar_estimate: Optional[str] = None
    explanation: Optional[str] = None
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

class ConnectivityStarlinkRequest(BaseModel):
    horizonSouthDeg: int  # 0-90
    canopyPct: int  # 0-100
    subscription_id: Optional[str] = None

class ConnectivityStarlinkResponse(BaseModel):
    risk_level: Optional[str] = None  # "low", "medium", "high"
    obstruction_score: Optional[float] = None
    explanation: Optional[str] = None
    reasons: Optional[List[str]] = None
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

# ----- A8: Campsite Index Scoring Models -----
class CampsiteIndexRequest(BaseModel):
    wind_gust_mph: float
    shade_score: float  # 0-1
    slope_pct: float
    access_score: float  # 0-1
    signal_score: float  # 0-1
    road_passability_score: float  # 0-100
    subscription_id: Optional[str] = None

class CampsiteIndexAutoRequest(BaseModel):
    latitude: float
    longitude: float
    subscription_id: Optional[str] = None

class CampsiteIndexResponse(BaseModel):
    score: Optional[int] = None
    breakdown: Optional[Dict[str, float]] = None
    explanations: Optional[List[str]] = None
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

# ----- A9: Claim Log Models -----
class ClaimHazardLocation(BaseModel):
    latitude: float
    longitude: float

# ----- Free Camping Models -----
class CampingSpot(BaseModel):
    name: str
    type: str  # 'BLM', 'National Forest', 'Bureau of Reclamation', etc.
    distance_miles: float
    latitude: float
    longitude: float
    description: str
    amenities: List[str]
    stay_limit: str
    cell_coverage: str  # 'none', 'poor', 'fair', 'good'
    access_difficulty: str  # 'easy', 'moderate', 'difficult', '4wd-required'
    elevation_ft: int
    rating: float  # 0-5
    free: bool
    source_id: Optional[str] = None
    phone: Optional[str] = None
    website: Optional[str] = None
    contact: Optional[str] = None

class FreeCampingRequest(BaseModel):
    latitude: float
    longitude: float
    radius_miles: int
    subscription_id: Optional[str] = None

class FreeCampingResponse(BaseModel):
    spots: List[CampingSpot]
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

# ----- Dump Station Models -----
class DumpStation(BaseModel):
    name: str
    type: str  # 'RV Park', 'Rest Stop', 'Gas Station', 'Standalone'
    distance_miles: float
    latitude: float
    longitude: float
    description: str
    has_potable_water: bool
    is_free: bool
    cost: str
    hours: str
    restrictions: List[str]
    access: str  # 'easy', 'moderate', 'difficult'
    rating: float
    address: Optional[str] = None
    website: Optional[str] = None
    phone: Optional[str] = None

class DumpStationRequest(BaseModel):
    latitude: float
    longitude: float
    radius_miles: int
    subscription_id: Optional[str] = None

class DumpStationResponse(BaseModel):
    stations: List[DumpStation]
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

# ----- Overnight Parking POI Models -----
class OvernightStop(BaseModel):
    name: str
    category: str
    label: str
    distance_miles: float
    latitude: float
    longitude: float
    osm_id: Optional[Any] = None
    address: Optional[str] = None
    phone: Optional[str] = None
    website: Optional[str] = None
    hours: Optional[str] = None
    notes: Optional[str] = None
    rating: Optional[float] = None
    user_ratings_total: Optional[int] = None
    open_now: Optional[bool] = None
    place_id: Optional[str] = None

class OvernightSearchRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    latitude: float = Field(..., alias="lat")
    longitude: float = Field(..., alias="lon")
    radius_miles: int
    subscription_id: Optional[str] = Field(None, alias="subscriptionId")

class OvernightSearchResponse(BaseModel):
    spots: List[OvernightStop]
    is_premium_locked: bool = False
    premium_message: Optional[str] = None
    ok: bool = True
    source: Optional[str] = None
    error: Optional[str] = None
    debug: Optional[Dict[str, Any]] = None

# ----- Last Chance Supply Models -----
class SupplyPoint(BaseModel):
    name: str
    type: str  # 'Grocery', 'Propane', 'Hardware'
    subtype: str  # 'Supermarket', 'Gas Station', 'Hardware Store', etc.
    distance_miles: float
    latitude: float
    longitude: float
    description: str
    hours: str
    phone: str
    amenities: List[str]
    rating: float
    address: Optional[str] = None
    formatted_address: Optional[str] = None
    vicinity: Optional[str] = None
    title: Optional[str] = None
    website: Optional[str] = None

class LastChanceRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    latitude: float = Field(..., alias="lat")
    longitude: float = Field(..., alias="lon")
    radius_miles: int
    subscription_id: Optional[str] = Field(None, alias="subscriptionId")

class LastChanceResponse(BaseModel):
    supplies: List[SupplyPoint]
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

# ----- RV Dealership Models -----
class RVDealership(BaseModel):
    name: str
    type: str  # 'Dealership', 'Service Center', 'Parts & Accessories'
    distance_miles: float
    latitude: float
    longitude: float
    description: str
    hours: str
    phone: str
    services: List[str]
    brands: List[str]
    rating: float
    address: Optional[str] = None
    website: Optional[str] = None

class RVDealershipRequest(BaseModel):
    latitude: float
    longitude: float
    radius_miles: int
    subscription_id: Optional[str] = None

class RVDealershipResponse(BaseModel):
    dealerships: List[RVDealership]
    is_premium_locked: bool = False
    premium_message: Optional[str] = None


class ClaimHazardEventModel(BaseModel):
    timestamp: str
    type: str
    severity: str
    location: ClaimHazardLocation
    notes: Optional[str] = None
    evidence: Optional[str] = None


class ClaimWeatherTimeRange(BaseModel):
    start: str
    end: str


class ClaimWeatherSnapshotModel(BaseModel):
    summary: str
    source: str
    time_range: ClaimWeatherTimeRange
    key_metrics: Dict[str, Any]


class ClaimLogRequest(BaseModel):
    routeId: str
    hazards: List[ClaimHazardEventModel]
    weatherSnapshot: ClaimWeatherSnapshotModel
    subscription_id: Optional[str] = None


class ClaimLogTotals(BaseModel):
    total_events: int
    by_type: Dict[str, int]
    by_severity: Dict[str, int]


class ClaimLogResponse(BaseModel):
    schema_version: str
    route_id: str
    generated_at: str
    hazards: List[Dict[str, Any]]
    weather_snapshot: Dict[str, Any]
    totals: ClaimLogTotals
    narrative: str
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

# ----- E1: Smart Departure & Hazard Alerts Models -----
class RouteWaypointRequest(BaseModel):
    """A waypoint for planned route."""
    latitude: float = Field(..., alias="lat")
    longitude: float = Field(..., alias="lon")
    name: Optional[str] = None

class RegisterPlannedTripRequest(BaseModel):
    """Register a planned trip for smart delay evaluation."""
    route_waypoints: List[RouteWaypointRequest]
    planned_departure_local: datetime  # Local departure time
    user_timezone: str  # e.g., "America/Denver"
    destination_name: Optional[str] = None
    subscription_id: Optional[str] = None

class RegisterPlannedTripResponse(BaseModel):
    """Response from registering a planned trip."""
    trip_id: str
    registered_at: datetime
    next_check_at: datetime
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

class RegisterPushTokenRequest(BaseModel):
    """Register Expo push token for notifications."""
    token: str  # Expo push token
    device_id: Optional[str] = None
    subscription_id: Optional[str] = None

class RegisterPushTokenResponse(BaseModel):
    """Response from registering push token."""
    success: bool
    message: str
    is_premium_locked: bool = False

class CheckNotificationRequest(BaseModel):
    """Check if a notification should be sent now (fallback endpoint)."""
    trip_id: str
    subscription_id: Optional[str] = None

class CheckNotificationResponse(BaseModel):
    """Response with notification decision."""
    should_notify: bool
    notification: Optional[Dict[str, Any]] = None
    is_premium_locked: bool = False
    premium_message: Optional[str] = None

# ==================== Helper Functions ====================

def haversine_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Calculate distance between two points in miles."""
    R = 3959  # Earth's radius in miles
    lat1_rad = math.radians(lat1)
    lat2_rad = math.radians(lat2)
    delta_lat = math.radians(lat2 - lat1)
    delta_lon = math.radians(lon2 - lon1)
    
    a = math.sin(delta_lat/2)**2 + math.cos(lat1_rad) * math.cos(lat2_rad) * math.sin(delta_lon/2)**2
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1-a))
    
    return R * c

def calculate_eta(distance_miles: float, avg_speed_mph: float = 55) -> int:
    """Calculate ETA in minutes."""
    return int((distance_miles / avg_speed_mph) * 60)

def extract_waypoints_from_route(encoded_polyline: str, interval_miles: float = RESAMPLE_MILES, departure_time: Optional[datetime] = None) -> List[Waypoint]:
    """Extract waypoints along route at specified intervals with ETAs."""
    try:
        if not encoded_polyline:
            logger.warning("extract_waypoints_from_route called with empty geometry")
            return []

        coords = decode_route_polyline(encoded_polyline)
        if not coords:
            return []
        
        waypoints = []
        total_distance = 0.0
        last_waypoint_distance = 0.0
        
        dep_time = departure_time or datetime.now()
        
        # Always include start point
        waypoints.append(Waypoint(
            lat=coords[0][0],
            lon=coords[0][1],
            name="Start",
            distance_from_start=0,
            eta_minutes=0,
            arrival_time=dep_time.isoformat()
        ))
        
        for i in range(1, len(coords)):
            lat1, lon1 = coords[i-1]
            lat2, lon2 = coords[i]
            segment_distance = haversine_distance(lat1, lon1, lat2, lon2)
            total_distance += segment_distance
            
            # Add waypoint if we've traveled enough distance
            if total_distance - last_waypoint_distance >= interval_miles:
                eta_mins = calculate_eta(total_distance)
                arrival = dep_time + timedelta(minutes=eta_mins)
                waypoints.append(Waypoint(
                    lat=lat2,
                    lon=lon2,
                    name=f"Mile {int(total_distance)}",
                    distance_from_start=round(total_distance, 1),
                    eta_minutes=eta_mins,
                    arrival_time=arrival.isoformat()
                ))
                last_waypoint_distance = total_distance
        
        # Always include end point
        end_lat, end_lon = coords[-1]
        if len(waypoints) == 1 or haversine_distance(
            waypoints[-1].lat, waypoints[-1].lon, end_lat, end_lon
        ) > 10:
            eta_mins = calculate_eta(total_distance)
            arrival = dep_time + timedelta(minutes=eta_mins)
            waypoints.append(Waypoint(
                lat=end_lat,
                lon=end_lon,
                name="Destination",
                distance_from_start=round(total_distance, 1),
                eta_minutes=eta_mins,
                arrival_time=arrival.isoformat()
            ))
        
        return waypoints
    except Exception as e:
        logger.error(f"Error extracting waypoints: {e}")
        return []

async def reverse_geocode(lat: float, lon: float) -> Optional[str]:
    """Reverse geocode coordinates to city/state using active provider."""
    try:
        return await get_providers().geocode.reverse_geocode(lat, lon)
    except Exception as e:
        logger.error(f"Reverse geocoding error for {lat},{lon}: {e}")
        return None


async def geocode_location(location: str) -> Optional[Dict[str, float]]:
    """Geocode a location string using active provider."""
    try:
        # Accept raw "lat,lon" inputs to bypass geocoding for numeric coordinates
        if location:
            parts = [p.strip() for p in location.split(",")]
            if len(parts) == 2:
                try:
                    lat_val = float(parts[0])
                    lon_val = float(parts[1])
                    if -90.0 <= lat_val <= 90.0 and -180.0 <= lon_val <= 180.0:
                        return {"lat": lat_val, "lon": lon_val}
                except ValueError:
                    pass

        require_mapbox_token()
        return await get_providers().geocode.geocode(location)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Geocoding error for {location}: {e}")
        return None


async def get_mapbox_route(origin_coords: Dict, dest_coords: Dict, waypoints: List[Dict] = None, options: Optional[Dict[str, Any]] = None) -> Optional[Dict]:
    """Get route using active directions provider (Mapbox in prod, fixtures in demo)."""
    try:
        require_mapbox_token()
        return await get_providers().directions.route(origin_coords, dest_coords, waypoints, options)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Directions provider error: {e}")
        return None


async def get_noaa_weather(lat: float, lon: float) -> Optional[WeatherData]:
    """Fetch waypoint weather directly from NWS points + forecastHourly endpoints."""
    cache_key = f"{_bucket_coord(lat):.2f}:{_bucket_coord(lon):.2f}"
    cached = _cache_get(_noaa_weather_cache, cache_key)
    if cached is not None:
        _noaa_cache_stats["weather_hits"] += 1
        return cached

    _noaa_cache_stats["weather_misses"] += 1

    point_url = f"https://api.weather.gov/points/{lat},{lon}"

    try:
        # NWS points can issue 301 redirects; enable follow_redirects so we land on the canonical URL.
        async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as client:
            point_resp = await client.get(point_url, headers=NOAA_HEADERS)
            _noaa_cache_stats["nws_http_calls"] += 1
            if point_resp.status_code != 200:
                logger.warning("NWS points lookup failed status=%s", point_resp.status_code)
                return None

            point_data = point_resp.json()
            props = point_data.get("properties") or {}
            forecast_url = props.get("forecastHourly")
            if not forecast_url:
                logger.warning("NWS points response missing forecastHourly")
                return None

            forecast_resp = await client.get(forecast_url, headers=NOAA_HEADERS)
            _noaa_cache_stats["nws_http_calls"] += 1
            if forecast_resp.status_code != 200:
                logger.warning("NWS forecastHourly failed status=%s", forecast_resp.status_code)
                return None

            forecast_data = forecast_resp.json() if forecast_resp else {}
            periods = (forecast_data.get("properties") or {}).get("periods") or []
            if not periods:
                return None

            current = periods[0]
            def _parse_wind(val: Optional[str]) -> str:
                if not val:
                    return "0 mph"
                matches = re.findall(r"\d+", str(val))
                if matches:
                    try:
                        return f"{max(int(m) for m in matches)} mph"
                    except Exception:
                        pass
                return str(val)

            temperature = current.get("temperature")
            wind_speed_raw = _parse_wind(current.get("windSpeed"))
            conditions = current.get("shortForecast") or current.get("detailedForecast") or ""

            hourly_forecast = []
            for entry in periods[:4]:
                hourly_forecast.append(
                    HourlyForecast(
                        time=entry.get("startTime", ""),
                        temperature=entry.get("temperature", 0),
                        conditions=entry.get("shortForecast", ""),
                        wind_speed=_parse_wind(entry.get("windSpeed")),
                        precipitation_chance=(entry.get("probabilityOfPrecipitation") or {}).get("value"),
                    )
                )

            weather = WeatherData(
                temperature=temperature,
                temperature_unit=current.get("temperatureUnit", "F"),
                wind_speed=wind_speed_raw,
                wind_direction=current.get("windDirection"),
                conditions=conditions,
                icon=current.get("icon"),
                humidity=(current.get("relativeHumidity") or {}).get("value"),
                is_daytime=current.get("isDaytime", True),
                hourly_forecast=hourly_forecast,
            )

            _cache_set(_noaa_weather_cache, cache_key, weather, ttl=NOAA_CACHE_TTL_SECONDS)
            return weather
    except Exception as e:  # noqa: BLE001
        logger.error(f"Weather provider error for {lat},{lon}: {e}")
        return None


async def get_noaa_alerts(lat: float, lon: float) -> Tuple[List[WeatherAlert], str]:
    """
    Fetch active NWS alerts for a point (alerts/active?point=lat,lon).

    Returns:
        (alerts, status) where status is one of:
            "ok"      — fetch succeeded; list may be empty (no active alerts)
            "timeout" — NWS endpoint did not respond within the timeout
            "error"   — HTTP error, parse failure, or other provider problem
    """
    cache_key = f"{_bucket_coord(lat):.2f}:{_bucket_coord(lon):.2f}"
    cached = _cache_get(_noaa_alerts_cache, cache_key)
    if cached is not None:
        _noaa_cache_stats["alerts_hits"] += 1
        return cached, "ok"  # cache only stores successful fetches

    _noaa_cache_stats["alerts_misses"] += 1

    try:
        url = f"https://api.weather.gov/alerts/active?point={lat},{lon}"
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.get(url, headers=NOAA_HEADERS)
            _noaa_cache_stats["nws_http_calls"] += 1
            if resp.status_code != 200:
                logger.warning("NWS alerts lookup failed status=%s", resp.status_code)
                return [], "error"

            data = resp.json() if resp else {}
            features = data.get("features") or []
            alerts: List[WeatherAlert] = []

            if ALERT_DEBUG:
                logger.info(
                    "nws_alerts_raw",
                    extra={"lat": round(lat, 4), "lon": round(lon, 4), "raw_count": len(features)},
                )

            for feat in features[:ALERTS_PER_WAYPOINT]:
                props = feat.get("properties") or {}
                alert_id = props.get("id") or feat.get("id") or str(uuid.uuid4())
                alerts.append(
                    WeatherAlert(
                        id=str(alert_id),
                        headline=props.get("headline") or props.get("event") or "Weather Alert",
                        severity=props.get("severity") or "Unknown",
                        event=props.get("event") or "Weather Event",
                        description=props.get("description") or props.get("headline") or "",
                        instruction=props.get("instruction"),
                        summary=props.get("description"),
                        urgency=props.get("urgency"),
                        sent=props.get("sent"),
                        issued=props.get("effective") or props.get("onset") or props.get("sent"),
                        areas=props.get("areaDesc"),
                        onset=props.get("onset"),
                        expires=props.get("expires"),
                        effective=props.get("effective"),
                        ends=props.get("ends"),
                        properties=props,
                        # Zero additional NWS calls: this rides along in the response
                        # already fetched above. None for zone/county-only alerts.
                        geometry=feat.get("geometry"),
                    )
                )

            _cache_set(_noaa_alerts_cache, cache_key, alerts, ttl=NOAA_CACHE_TTL_SECONDS)
            return alerts, "ok"
    except httpx.TimeoutException as e:
        logger.warning(f"Alerts timeout for {lat},{lon}: {e}")
        return [], "timeout"
    except Exception as e:  # noqa: BLE001
        logger.error(f"Alerts provider error for {lat},{lon}: {e}")
        return [], "error"

def generate_packing_suggestions(waypoints_weather: List[WaypointWeather]) -> List[PackingSuggestion]:
    """Generate packing suggestions based on weather conditions."""
    suggestions = []
    
    temps = []
    has_rain = False
    has_snow = False
    has_wind = False
    has_sun = False
    
    for wp in waypoints_weather:
        if wp.weather:
            if wp.weather.temperature:
                temps.append(wp.weather.temperature)
            
            conditions = (wp.weather.conditions or '').lower()
            if 'rain' in conditions or 'shower' in conditions:
                has_rain = True
            if 'snow' in conditions or 'flurr' in conditions:
                has_snow = True
            if 'wind' in conditions:
                has_wind = True
            if 'sun' in conditions or 'clear' in conditions:
                has_sun = True
            
            # Check wind speed
            wind = wp.weather.wind_speed or ''
            if any(str(x) in wind for x in range(15, 50)):
                has_wind = True
    
    # Temperature-based suggestions
    if temps:
        min_temp = min(temps)
        max_temp = max(temps)
        
        if min_temp < 40:
            suggestions.append(PackingSuggestion(
                item="Warm jacket",
                reason=f"Temperatures as low as {min_temp}°F expected",
                priority="essential"
            ))
        if min_temp < 32:
            suggestions.append(PackingSuggestion(
                item="Gloves & hat",
                reason="Freezing temperatures along route",
                priority="essential"
            ))
        if max_temp > 85:
            suggestions.append(PackingSuggestion(
                item="Extra water",
                reason=f"High temperatures up to {max_temp}°F",
                priority="essential"
            ))
        if max_temp - min_temp > 20:
            suggestions.append(PackingSuggestion(
                item="Layers",
                reason=f"Temperature range of {max_temp - min_temp}°F",
                priority="recommended"
            ))
    
    # Condition-based suggestions
    if has_rain:
        suggestions.append(PackingSuggestion(
            item="Umbrella/rain jacket",
            reason="Rain expected along route",
            priority="essential"
        ))
    if has_snow:
        suggestions.append(PackingSuggestion(
            item="Snow gear & emergency kit",
            reason="Snow conditions expected",
            priority="essential"
        ))
    if has_wind:
        suggestions.append(PackingSuggestion(
            item="Windbreaker",
            reason="Windy conditions expected",
            priority="recommended"
        ))
    if has_sun:
        suggestions.append(PackingSuggestion(
            item="Sunglasses",
            reason="Sunny conditions expected",
            priority="recommended"
        ))
        suggestions.append(PackingSuggestion(
            item="Sunscreen",
            reason="Sun exposure during drive",
            priority="optional"
        ))
    
    # Always recommend
    suggestions.append(PackingSuggestion(
        item="Phone charger",
        reason="Keep devices charged for navigation",
        priority="essential"
    ))
    suggestions.append(PackingSuggestion(
        item="Snacks & water",
        reason="Stay hydrated and energized",
        priority="recommended"
    ))
    
    return suggestions[:8]  # Limit to 8 suggestions

def build_weather_timeline(waypoints_weather: List[WaypointWeather]) -> List[HourlyForecast]:
    """Build a combined weather timeline from all waypoints."""
    timeline = []
    seen_times = set()
    
    for wp in waypoints_weather:
        if wp.weather and wp.weather.hourly_forecast:
            for forecast in wp.weather.hourly_forecast[:4]:  # First 4 hours from each
                if forecast.time not in seen_times:
                    timeline.append(forecast)
                    seen_times.add(forecast.time)
    
    # Sort by time
    timeline.sort(key=lambda x: x.time)
    return timeline[:12]  # Return up to 12 hours

def calculate_safety_score(waypoints_weather: List[WaypointWeather], vehicle_type: str = "car") -> SafetyScore:
    """Calculate safety score based on weather conditions and vehicle type."""
    vehicle = VEHICLE_TYPES.get(vehicle_type, VEHICLE_TYPES["car"])
    
    base_score = 100
    factors = []
    recommendations = []
    
    for wp in waypoints_weather:
        if not wp.weather:
            continue
            
        # Temperature risks
        temp = wp.weather.temperature or 70
        if temp < 32:
            penalty = 15 * vehicle["ice_sensitivity"]
            base_score -= penalty
            if "Freezing temperatures - ice risk" not in factors:
                factors.append("Freezing temperatures - ice risk")
                recommendations.append("Reduce speed on bridges and overpasses")
        elif temp < 40:
            base_score -= 5 * vehicle["ice_sensitivity"]
            
        # Wind risks
        wind_str = wp.weather.wind_speed or "0 mph"
        try:
            wind_speed = int(''.join(filter(str.isdigit, wind_str.split()[0])))
        except:
            wind_speed = 0
            
        if wind_speed > 30:
            penalty = 20 * vehicle["wind_sensitivity"]
            base_score -= penalty
            if "High winds" not in factors:
                factors.append("High winds")
                if vehicle_type in ["semi", "rv", "trailer", "motorcycle"]:
                    recommendations.append("Consider delaying trip - dangerous wind conditions for your vehicle")
                else:
                    recommendations.append("Maintain firm grip on steering wheel")
        elif wind_speed > 20:
            base_score -= 8 * vehicle["wind_sensitivity"]
            
        # Visibility/condition risks
        conditions = (wp.weather.conditions or "").lower()
        if "snow" in conditions or "blizzard" in conditions:
            penalty = 25 * vehicle["visibility_sensitivity"]
            base_score -= penalty
            if "Snow/winter conditions" not in factors:
                factors.append("Snow/winter conditions")
                recommendations.append("Use winter driving mode, increase following distance")
        elif "rain" in conditions or "storm" in conditions:
            penalty = 15 * vehicle["visibility_sensitivity"]
            base_score -= penalty
            if "Rain/storm conditions" not in factors:
                factors.append("Rain/storm conditions")
                recommendations.append("Turn on headlights, reduce speed")
        elif "fog" in conditions:
            penalty = 20 * vehicle["visibility_sensitivity"]
            base_score -= penalty
            if "Low visibility - fog" not in factors:
                factors.append("Low visibility - fog")
                recommendations.append("Use low beam headlights, avoid sudden stops")
                
        # Alerts
        for alert in wp.alerts:
            if alert.severity in ["Extreme", "Severe"]:
                base_score -= 20
                if alert.event not in factors:
                    factors.append(f"Weather alert: {alert.event}")
    
    # Clamp score
    final_score = max(0, min(100, int(base_score)))
    
    # Determine risk level
    if final_score >= 80:
        risk_level = "low"
    elif final_score >= 60:
        risk_level = "moderate"
    elif final_score >= 40:
        risk_level = "high"
    else:
        risk_level = "extreme"
        recommendations.insert(0, "⚠️ Consider postponing trip if possible")
    
    if not factors:
        factors.append("Good driving conditions")
    if not recommendations:
        recommendations.append("Safe travels! Normal driving conditions expected")
        
    return SafetyScore(
        overall_score=final_score,
        risk_level=risk_level,
        vehicle_type=vehicle.get("name", vehicle_type),
        factors=factors[:5],
        recommendations=recommendations[:4]
    )

def compute_total_distance_miles(
    route_data: Optional[dict],
    turn_by_turn: Optional[List[TurnByTurnStep]] = None,
    waypoints_weather: Optional[List[WaypointWeather]] = None,
) -> float:
    """Compute total route distance in miles with safe fallbacks."""
    route_data = route_data or {}
    route_distance_raw = (
        route_data.get("distance")
        or sum((leg.get("distance") or 0.0) for leg in route_data.get("legs", []))
        or 0.0
    )
    if ROUTECAST_MODE in {"demo", "test"}:
        total_distance_miles = float(route_distance_raw)
    else:
        total_distance_miles = route_distance_raw / 1609.344

    if total_distance_miles <= 0 and turn_by_turn:
        step_dist = sum(s.distance_miles or 0.0 for s in turn_by_turn)
        if step_dist > 0:
            total_distance_miles = float(step_dist)

    if total_distance_miles <= 0 and waypoints_weather:
        last_wp = waypoints_weather[-1].waypoint if waypoints_weather else None
        if last_wp and last_wp.distance_from_start is not None:
            total_distance_miles = float(last_wp.distance_from_start)

    return max(total_distance_miles, 0.0)


def generate_hazard_alerts(
    waypoints_weather: List[WaypointWeather],
    departure_time: datetime,
    total_route_miles: Optional[float] = None,
    total_route_minutes: Optional[float] = None,
    route_id: Optional[str] = None,
) -> List[HazardAlert]:
    """Generate proactive hazard alerts with countdown timers."""
    alerts: List[HazardAlert] = []

    cfg = HAZARD_CONFIG

    def sanitize_span(span: Optional[float]) -> Optional[float]:
        if span is None:
            return None
        span = max(0.0, span)
        if total_route_miles is not None:
            span = min(span, max(0.0, total_route_miles))
        if span < 0.1:
            return None
        return round(span, 1)

    def hazard_span_miles(idx: int, predicate) -> Optional[float]:
        if idx < 0 or idx >= len(waypoints_weather):
            return None
        wp = waypoints_weather[idx]
        if wp.waypoint.distance_from_start is None:
            return None
        start_dist = wp.waypoint.distance_from_start
        end_dist = wp.waypoint.distance_from_start

        j = idx - 1
        while j >= 0:
            prev = waypoints_weather[j]
            if prev.waypoint.distance_from_start is None or not predicate(prev):
                break
            start_dist = prev.waypoint.distance_from_start
            j -= 1

        j = idx + 1
        while j < len(waypoints_weather):
            nxt = waypoints_weather[j]
            if nxt.waypoint.distance_from_start is None or not predicate(nxt):
                break
            end_dist = nxt.waypoint.distance_from_start
            j += 1

        span = max(0.0, end_dist - start_dist)
        return sanitize_span(span)

    def is_ice_wp(wp: WaypointWeather) -> bool:
        cond = (wp.weather.conditions or "").lower() if wp.weather else ""
        temp = wp.weather.temperature if wp.weather else None
        return (temp is not None and temp <= cfg["ice_temp_f"]) or any(k in cond for k in ["ice", "freezing", "sleet", "freezing rain"])

    def is_snow_wp(wp: WaypointWeather) -> bool:
        cond = (wp.weather.conditions or "").lower() if wp.weather else ""
        return "snow" in cond or "blizzard" in cond

    def is_slippery_wp(wp: WaypointWeather) -> bool:
        cond = (wp.weather.conditions or "").lower() if wp.weather else ""
        temp = wp.weather.temperature if wp.weather else None
        return (temp is not None and temp <= cfg["slippery_temp_f"]) or any(k in cond for k in ["sleet", "freezing", "black ice", "icy"])

    def build_conditions_detail(wp: WaypointWeather) -> str:
        if not wp.weather:
            return ""
        parts = []
        if wp.weather.temperature is not None:
            parts.append(f"{wp.weather.temperature}°F")
        cond = wp.weather.conditions or ""
        if cond:
            parts.append(cond)
        wind = wp.weather.wind_speed or ""
        if wind:
            parts.append(f"Wind {wind}")
        return ", ".join(parts)

    def level_for_severity(sev: str) -> str:
        sev_l = (sev or "").lower()
        if sev_l in {"extreme", "high"}:
            return "Hazard"
        if sev_l == "medium":
            return "Advisory"
        if sev_l == "low":
            return "Watch"
        return "Unknown"

    def driver_advice(h_type: str, severity: str, *, include_bridges: bool = False) -> str:
        h_type = (h_type or "").lower()
        sev = (severity or "").lower()
        if h_type in {"ice", "snow"}:
            base = "Reduce speed, use chains if required"
            if include_bridges:
                base += ", watch bridges/overpasses for black ice"
            return base + "."
        if h_type == "rain":
            return "Increase following distance; consider waiting at next truck stop if heavy downpour."
        if h_type == "wind":
            return "High-profile vehicles: reduce speed and consider stopping if crosswinds increase."
        if h_type == "visibility":
            return "Use low beams, slow down, and allow extra stopping distance."
        if sev in {"extreme", "high"}:
            return "Reduce speed and prepare to stop if conditions worsen."
        return "Drive cautiously and allow extra stopping distance."

    def parse_wind(wind_str: Optional[str]) -> int:
        if not wind_str:
            return 0
        digits = "".join(ch for ch in wind_str if ch.isdigit())
        try:
            return int(digits) if digits else 0
        except Exception:
            return 0

    def precip_label(conditions: str) -> str:
        c = conditions.lower()
        if "freezing rain" in c or "freezing drizzle" in c:
            return "freezing rain"
        if "sleet" in c:
            return "sleet"
        if "snow" in c or "blizzard" in c:
            return "snow"
        if "storm" in c or "thunder" in c:
            return "thunderstorm"
        if "drizzle" in c:
            return "drizzle"
        if "rain" in c:
            return "rain"
        return conditions or "precipitation"

    def build_rationale(**kwargs) -> str:
        parts = []
        for k, v in kwargs.items():
            parts.append(f"{k}={v}")
        return ", ".join(parts)

    def normalize_label(label: Optional[str]) -> str:
        if not label:
            return "unnamed road"
        return " ".join(label.strip().lower().split())

    def compute_hazard_id(alert: HazardAlert) -> str:
        start = round(alert.distance_miles or 0.0, 1)
        span = round(alert.span_miles or cfg["default_span_miles"], 1)
        road = normalize_label(alert.road_name)
        level = (alert.alert_level or alert.severity or "").lower()
        raw = f"{alert.type.lower()}|{level}|{road}|{start}|{span}"
        return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]

    def extract_road_and_span(text: Optional[str]) -> tuple[Optional[str], Optional[float]]:
        if not text:
            return None, None
        road = None
        span = None
        # Simple highway pattern match (I-80, US-50, SR 24, Hwy 101)
        road_match = re.search(r"\b(I-[0-9]{1,3}|US[- ]?[0-9]{1,3}|SR[- ]?[0-9]{1,3}|Hwy[- ]?[0-9]{1,3})\b", text, re.IGNORECASE)
        if road_match:
            road = road_match.group(1)
        span_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:mile|mi)\b", text, re.IGNORECASE)
        if span_match:
            try:
                span = float(span_match.group(1))
            except Exception:
                span = None
        return road, span

    def classify_level(event_name: Optional[str]) -> str:
        if not event_name:
            return "Unknown"
        name = event_name.lower()
        if "warning" in name:
            return "Warning"
        if "watch" in name:
            return "Watch"
        if "advisory" in name:
            return "Advisory"
        if "statement" in name:
            return "Statement"
        return "Unknown"

    def primary_precip(temp_f: Optional[float], conditions: str) -> str:
        c = (conditions or "").lower()
        snowy_terms = ["snow", "blizzard", "sleet", "freezing", "wintry", "ice"]
        precip_terms = ["snow", "sleet", "freezing", "rain", "drizzle", "storm", "shower", "precip"]
        has_snowy = any(k in c for k in snowy_terms)
        has_precip = any(k in c for k in precip_terms)
        if has_snowy:
            return "snow"
        if temp_f is not None and temp_f <= 34 and has_precip:
            return "snow"
        if has_precip:
            return "rain"
        return "none"

    def compute_eta(distance_miles: float) -> int:
        if total_route_miles and total_route_minutes is not None:
            miles = max(total_route_miles, 1e-3)
            minutes = max(total_route_minutes or 0.0, 0.0)
            ratio = max(0.0, distance_miles) / miles
            return int(round(ratio * minutes))
        return calculate_eta(distance_miles)

    def pick_driver_action(level: str, instruction: Optional[str]) -> str:
        if instruction:
            return instruction.strip()
        lookup = {
            "Warning": "Reduce speed and be prepared to stop if conditions worsen.",
            "Watch": "Stay alert and plan for changing conditions ahead.",
            "Advisory": "Use caution and allow extra travel time.",
            "Statement": "Monitor conditions and drive cautiously.",
        }
        return lookup.get(level, "Drive with caution and follow posted guidance.")

    def extract_wind_gust_mph(weather: Optional[WeatherData]) -> Optional[int]:
        if not weather:
            return None
        gust_candidates = [
            getattr(weather, "wind_gust", None),
            getattr(weather, "wind_gust_mph", None),
            getattr(weather, "gust", None),
            getattr(weather, "gust_mph", None),
        ]
        for gust in gust_candidates:
            if gust is None:
                continue
            if isinstance(gust, (int, float)):
                return int(round(gust))
            if isinstance(gust, str):
                parsed = parse_wind(gust)
                if parsed:
                    return parsed
        return None

    def compute_precip_intensity(conditions: Optional[str], precip_type: str) -> Optional[str]:
        cond = (conditions or "").lower()
        if not cond and precip_type == "none":
            return None
        if any(key in cond for key in ["whiteout", "blizzard", "heavy", "torrential", "downpour"]):
            return "heavy"
        if any(key in cond for key in ["moderate", "steady"]):
            return "moderate"
        if any(key in cond for key in ["light", "drizzle", "shower", "sprinkle"]):
            return "light"
        if precip_type in {"snow", "rain"}:
            return "moderate"
        return None

    def compute_visibility_label(conditions: Optional[str], precip_type: str, wind_mph: int) -> str:
        cond = (conditions or "").lower()
        heavy_snow = precip_type == "snow" and ("heavy" in cond or "blizzard" in cond or "whiteout" in cond)
        moderate_snow = precip_type == "snow" and "snow" in cond
        foggy = "fog" in cond
        if heavy_snow or wind_mph > 25:
            return "Severely Reduced"
        if moderate_snow or wind_mph >= 15 or foggy:
            return "Reduced"
        return "Normal"

    def apply_weather_fields(
        alert: HazardAlert,
        *,
        temp_f: Optional[int],
        wind_mph: Optional[int],
        wind_gust_mph: Optional[int],
        precip_type: str,
        precip_intensity: Optional[str],
        visibility: Optional[str],
    ) -> None:
        alert.temp_f = temp_f
        alert.wind_mph = wind_mph if wind_mph is not None else None
        alert.wind_gust_mph = wind_gust_mph
        alert.precip_type = precip_type if precip_type != "none" else None
        alert.precip_intensity = precip_intensity
        alert.visibility = visibility

    def enrich_alert_fields(alert: HazardAlert):
        if not alert.road_name or alert.span_miles is None:
            for text in [alert.full_description, alert.description, alert.message, alert.recommendation]:
                road, span = extract_road_and_span(text or "")
                if not alert.road_name and road:
                    alert.road_name = road
                if alert.span_miles is None and span is not None:
                    alert.span_miles = span
                if alert.road_name and alert.span_miles is not None:
                    break

        if not alert.alert_level:
            level_map = {"extreme": "Warning", "high": "Warning", "medium": "Advisory", "low": "Statement"}
            alert.alert_level = level_map.get(alert.severity.lower(), "Unknown") if hasattr(alert, "severity") else "Unknown"

        if not alert.driver_action:
            alert.driver_action = alert.recommendation or "Drive with caution and follow posted guidance."
    
    seen_primary: Dict[float, tuple[str, str]] = {}

    for idx, wp in enumerate(waypoints_weather):
        if not wp.weather:
            continue
            
        distance = wp.waypoint.distance_from_start or 0
        eta_mins = compute_eta(distance)
        location_name = wp.waypoint.name or f"Mile {int(distance)}"
        road_name = wp.waypoint.name or "Unnamed road"
        conditions_detail = build_conditions_detail(wp)
        wind_speed = parse_wind(wp.weather.wind_speed)
        precip_type = primary_precip(wp.weather.temperature, wp.weather.conditions or "")
        temp_f = wp.weather.temperature
        wind_gust_mph = extract_wind_gust_mph(wp.weather)
        precip_intensity = compute_precip_intensity(wp.weather.conditions, precip_type)
        visibility_level = compute_visibility_label(wp.weather.conditions, precip_type, wind_speed)

        # Include any active NWS alerts with full detail fields
        for nws in wp.alerts:
            severity_raw = (nws.severity or "medium").lower()
            severity = {
                "extreme": "extreme",
                "severe": "high",
                "moderate": "medium",
                "minor": "low",
            }.get(severity_raw, severity_raw or "medium")

            road_name, span_miles = extract_road_and_span(nws.description or nws.summary or nws.headline or "")
            span_miles = sanitize_span(span_miles)
            alert_level = classify_level(nws.event or nws.headline)
            driver_action = pick_driver_action(alert_level, nws.instruction)
            rationale = build_rationale(source="nws", event=nws.event or nws.headline)

            props = {
                "event": nws.event,
                "headline": nws.headline,
                "description": nws.description,
                "instruction": nws.instruction,
                "areaDesc": nws.areas,
                "onset": nws.onset,
                "expires": nws.expires,
                "effective": nws.effective,
                "ends": nws.ends,
                "urgency": nws.urgency,
                "sent": nws.sent,
                "issued": nws.issued,
            }

            alert_obj = HazardAlert(
                type="nws",
                severity=severity,
                distance_miles=distance,
                eta_minutes=eta_mins,
                message=nws.headline or nws.event or "Weather Alert",
                recommendation="Follow NWS guidance and monitor local conditions",
                countdown_text=f"{nws.event or 'Alert'} near mile {int(distance)}",
                location_name=location_name,
                event=nws.event,
                headline=nws.headline,
                description=nws.description,
                full_description=nws.description,
                instruction=nws.instruction,
                areaDesc=nws.areas,
                onset=nws.onset,
                expires=nws.expires,
                properties=props,
                road_name=road_name,
                span_miles=span_miles,
                alert_level=alert_level,
                driver_action=driver_action,
                rationale=rationale,
            )
            apply_weather_fields(
                alert_obj,
                temp_f=temp_f,
                wind_mph=wind_speed,
                wind_gust_mph=wind_gust_mph,
                precip_type=precip_type,
                precip_intensity=precip_intensity,
                visibility=visibility_level,
            )
            enrich_alert_fields(alert_obj)
            alerts.append(alert_obj)
        
        # Wind hazards
        if wind_speed >= cfg["wind_medium_mph"]:
            if wind_speed >= cfg["wind_extreme_mph"]:
                severity = "extreme"
            elif wind_speed >= cfg["wind_high_mph"]:
                severity = "high"
            else:
                severity = "medium"
            alert_level = level_for_severity(severity)
            driver_action = driver_advice("wind", severity)
            rationale = build_rationale(wind_mph=wind_speed, threshold_medium=cfg["wind_medium_mph"], threshold_high=cfg["wind_high_mph"], threshold_extreme=cfg["wind_extreme_mph"])
            alert_obj = HazardAlert(
                type="wind",
                severity=severity,
                distance_miles=distance,
                eta_minutes=eta_mins,
                message=f"Strong winds of {wind_speed} mph",
                recommendation=f"Reduce speed to {max(35, 65 - wind_speed + 25)} mph",
                countdown_text=f"High winds in {eta_mins} minutes" if eta_mins > 0 else "High winds at start",
                location_name=location_name,
                road_name=road_name,
                span_miles=None,
                alert_level=alert_level,
                driver_action=driver_action,
                description=conditions_detail or None,
                full_description=conditions_detail or None,
                rationale=rationale,
            )
            apply_weather_fields(
                alert_obj,
                temp_f=temp_f,
                wind_mph=wind_speed,
                wind_gust_mph=wind_gust_mph,
                precip_type=precip_type,
                precip_intensity=precip_intensity,
                visibility=visibility_level,
            )
            enrich_alert_fields(alert_obj)
            alerts.append(alert_obj)
            
        # Rain/visibility hazards
        conditions = (wp.weather.conditions or "").lower()
        if precip_type == "rain" and ("heavy rain" in conditions or "storm" in conditions):
            span = hazard_span_miles(idx, is_slippery_wp)
            alert_level = level_for_severity("high")
            driver_action = driver_advice("rain", "high")
            rationale = build_rationale(conditions=conditions, span_miles=span or cfg["default_span_miles"], wind_mph=wind_speed)
            alert_obj = HazardAlert(
                type="rain",
                severity="high",
                distance_miles=distance,
                eta_minutes=eta_mins,
                message=f"Heavy rain expected (wind {wind_speed} mph)" if wind_speed else "Heavy rain expected",
                recommendation="Reduce speed, increase following distance to 4+ seconds; consider waiting at next truck stop",
                countdown_text=f"Heavy rain in {eta_mins} minutes at mile {int(distance)}",
                location_name=location_name,
                road_name=road_name,
                span_miles=span,
                alert_level=alert_level,
                driver_action=driver_action,
                description=conditions_detail or None,
                full_description=conditions_detail or None,
                rationale=rationale,
            )
            apply_weather_fields(
                alert_obj,
                temp_f=temp_f,
                wind_mph=wind_speed,
                wind_gust_mph=wind_gust_mph,
                precip_type=precip_type,
                precip_intensity=precip_intensity,
                visibility=visibility_level,
            )
            enrich_alert_fields(alert_obj)
            alerts.append(alert_obj)
            key = round(distance, 1)
            seen_primary[key] = ("rain", "high")
        elif precip_type == "rain" and ("rain" in conditions or "shower" in conditions):
            span = hazard_span_miles(idx, is_slippery_wp)
            alert_level = level_for_severity("medium")
            driver_action = driver_advice("rain", "medium")
            rationale = build_rationale(conditions=conditions, span_miles=span or cfg["default_span_miles"])
            alert_obj = HazardAlert(
                type="rain",
                severity="medium",
                distance_miles=distance,
                eta_minutes=eta_mins,
                message="Rain expected",
                recommendation="Turn on headlights and wipers",
                countdown_text=f"Rain in {eta_mins} minutes",
                location_name=location_name,
                road_name=road_name,
                span_miles=span,
                alert_level=alert_level,
                driver_action=driver_action,
                description=conditions_detail or None,
                full_description=conditions_detail or None,
                rationale=rationale,
            )
            apply_weather_fields(
                alert_obj,
                temp_f=temp_f,
                wind_mph=wind_speed,
                wind_gust_mph=wind_gust_mph,
                precip_type=precip_type,
                precip_intensity=precip_intensity,
                visibility=visibility_level,
            )
            enrich_alert_fields(alert_obj)
            key = round(distance, 1)
            prev = seen_primary.get(key)
            if not prev or prev != ("rain", "medium"):
                alerts.append(alert_obj)
                seen_primary[key] = ("rain", "medium")
            
        # Snow/ice hazards
        if precip_type == "snow":
            span = hazard_span_miles(idx, is_snow_wp)
            alert_level = level_for_severity("high")
            whiteout = wind_speed >= 35
            driver_action = driver_advice("snow", "high", include_bridges=(wp.weather.temperature or 999) <= 34)
            rationale = build_rationale(conditions=conditions, temp_f=wp.weather.temperature, wind_mph=wind_speed, span_miles=span or cfg["default_span_miles"])
            message = "Whiteout risk: blowing snow" if whiteout else "Snow expected"
            if wp.weather.temperature is not None:
                message += f" ({wp.weather.temperature}°F"
                if wind_speed:
                    message += f", wind {wind_speed} mph"
                message += ")"
            alert_obj = HazardAlert(
                type="whiteout" if whiteout else "snow",
                severity="extreme" if whiteout else "high",
                distance_miles=distance,
                eta_minutes=eta_mins,
                message=message,
                recommendation="Visibility may drop to near zero; slow sharply or pause travel" if whiteout else "Reduce speed by 50%, chains may be required; plan for reduced traction",
                countdown_text=f"Snow in {eta_mins} minutes" if not whiteout else f"Whiteout risk in {eta_mins} minutes",
                location_name=location_name,
                road_name=road_name,
                span_miles=span,
                alert_level=alert_level if not whiteout else "Warning",
                driver_action=driver_action,
                description=conditions_detail or None,
                full_description=conditions_detail or None,
                rationale=rationale,
            )
            apply_weather_fields(
                alert_obj,
                temp_f=temp_f,
                wind_mph=wind_speed,
                wind_gust_mph=wind_gust_mph,
                precip_type=precip_type,
                precip_intensity=precip_intensity,
                visibility=visibility_level,
            )
            enrich_alert_fields(alert_obj)
            key = round(distance, 1)
            prev = seen_primary.get(key)
            if not prev or prev != (alert_obj.type, alert_obj.severity):
                alerts.append(alert_obj)
                seen_primary[key] = (alert_obj.type, alert_obj.severity)
            
        # Temperature-based ice warnings
        temp = wp.weather.temperature or 70
        if temp <= cfg["ice_temp_f"]:
            span = hazard_span_miles(idx, is_ice_wp)
            alert_level = level_for_severity("high")
            include_bridges = True if any(k in conditions for k in ["rain", "snow", "drizzle", "sleet", "freezing"]) else False
            driver_action = driver_advice("ice", "high", include_bridges=include_bridges)
            rationale = build_rationale(temp_f=temp, threshold=cfg["ice_temp_f"], span_miles=span or cfg["default_span_miles"], wind_mph=wind_speed)
            message = f"Ice risk: {temp}°F"
            if wind_speed:
                message += f", wind {wind_speed} mph"
            alert_obj = HazardAlert(
                type="ice",
                severity="high",
                distance_miles=distance,
                eta_minutes=eta_mins,
                message=message,
                recommendation="Reduce speed; black ice likely on bridges/overpasses" if include_bridges else "Reduce speed; traction reduced",
                countdown_text=f"Ice risk in {eta_mins} minutes",
                location_name=location_name,
                road_name=road_name,
                span_miles=span,
                alert_level=alert_level,
                driver_action=driver_action,
                description=conditions_detail or None,
                full_description=conditions_detail or None,
                rationale=rationale,
            )
            apply_weather_fields(
                alert_obj,
                temp_f=temp_f,
                wind_mph=wind_speed,
                wind_gust_mph=wind_gust_mph,
                precip_type=precip_type,
                precip_intensity=precip_intensity,
                visibility=visibility_level,
            )
            enrich_alert_fields(alert_obj)
            alerts.append(alert_obj)
            
        # Fog warnings
        if "fog" in conditions:
            span = hazard_span_miles(idx, is_slippery_wp)
            alert_level = level_for_severity("medium")
            driver_action = driver_advice("visibility", "medium")
            rationale = build_rationale(conditions=conditions, span_miles=span or cfg["default_span_miles"])
            alert_obj = HazardAlert(
                type="visibility",
                severity="high",
                distance_miles=distance,
                eta_minutes=eta_mins,
                message="Fog reducing visibility",
                recommendation="Use low beams, reduce speed to match visibility",
                countdown_text=f"Fog in {eta_mins} minutes",
                location_name=location_name,
                road_name=road_name,
                span_miles=span,
                alert_level=alert_level,
                driver_action=driver_action,
                description=conditions_detail or None,
                full_description=conditions_detail or None,
                rationale=rationale,
            )
            apply_weather_fields(
                alert_obj,
                temp_f=temp_f,
                wind_mph=wind_speed,
                wind_gust_mph=wind_gust_mph,
                precip_type=precip_type,
                precip_intensity=precip_intensity,
                visibility=visibility_level,
            )
            enrich_alert_fields(alert_obj)
            alerts.append(alert_obj)
            
        # Weather alerts from NOAA - keep all, dedupe later by NWS alert id
        for alert in wp.alerts:
            alert_id = getattr(alert, "id", None) or getattr(alert, "alert_id", None)
            severity_val = (getattr(alert, "severity", None) or "").title()
            severity_map = {"Extreme": "extreme", "Severe": "high", "Moderate": "medium", "Minor": "low"}
            alert_obj = HazardAlert(
                type="alert",
                severity=severity_map.get(severity_val, "medium"),
                distance_miles=distance,
                eta_minutes=eta_mins,
                message=alert.event,
                recommendation=(alert.headline or alert.event or "")[:120],
                countdown_text=f"{alert.event} in {eta_mins} minutes",
                location_name=location_name,
                event=alert.event,
                headline=alert.headline,
                description=getattr(alert, "description", None),
                full_description=getattr(alert, "description", None),
                instruction=getattr(alert, "instruction", None),
                areaDesc=getattr(alert, "areas", None),
                onset=getattr(alert, "onset", None),
                expires=getattr(alert, "expires", None),
                properties=alert.model_dump() if hasattr(alert, "model_dump") else None,
                alert_id=alert_id,
                id=alert_id,
            )
            apply_weather_fields(
                alert_obj,
                temp_f=temp_f,
                wind_mph=wind_speed,
                wind_gust_mph=wind_gust_mph,
                precip_type=precip_type,
                precip_intensity=precip_intensity,
                visibility=visibility_level,
            )
            enrich_alert_fields(alert_obj)
            alerts.append(alert_obj)
    
    def merge_adjacent(alert_list: List[HazardAlert]) -> List[HazardAlert]:
        merged: List[HazardAlert] = []
        gap = cfg["merge_gap_miles"]
        default_span = cfg["default_span_miles"]

        for alert in sorted(alert_list, key=lambda a: a.distance_miles or 0):
            start = max(0.0, alert.distance_miles or 0.0)
            span = sanitize_span(alert.span_miles)
            span = span if span is not None else default_span
            end = start + span

            if merged:
                prev = merged[-1]
                same_type_level = (alert.type == prev.type) and (((alert.severity or alert.alert_level or "").lower()) == ((prev.severity or prev.alert_level or "").lower()))
                allow_any_road = alert.type in {"rain", "snow", "whiteout", "ice"}
                roads_compatible = allow_any_road or (not prev.road_name) or (not alert.road_name) or (prev.road_name == alert.road_name)
                if same_type_level and roads_compatible:
                    prev_start = max(0.0, prev.distance_miles or 0.0)
                    prev_span = sanitize_span(prev.span_miles)
                    prev_span = prev_span if prev_span is not None else default_span
                    prev_end = prev_start + prev_span
                    gap_miles = start - prev_end
                    if gap_miles <= gap:
                        new_end = max(prev_end, end)
                        new_span = sanitize_span(new_end - prev_start)
                        prev.span_miles = new_span
                        prev.distance_miles = prev_start
                        if not prev.road_name:
                            prev.road_name = alert.road_name
                        continue

            alert.span_miles = sanitize_span(span)
            alert.distance_miles = start
            merged.append(alert)
        return merged

    merged_alerts = merge_adjacent(alerts)

    # Deduplicate by message content + start (second level deduplication)
    seen_messages = set()
    unique_alerts = []
    for alert in merged_alerts:
        start_key = round(alert.distance_miles or 0.0, 1)
        message_key = f"{alert.type}:{alert.message}:{start_key}"
        if message_key not in seen_messages:
            seen_messages.add(message_key)
            unique_alerts.append(alert)
    
    # Sort by severity (most critical first), then by distance (earlier), then by type priority, then by span descending
    severity_order = {"extreme": 0, "high": 1, "medium": 2, "low": 3}
    type_priority = {"ice": 0, "whiteout": 0, "snow": 1, "rain": 2}
    unique_alerts.sort(
        key=lambda x: (
            severity_order.get(x.severity, 3),
            round(x.distance_miles or 0, 1),
            type_priority.get(x.type, 5),
            -(x.span_miles or 0),
        )
    )

    # Collapse duplicates at identical start miles: keep the highest-severity/type-priority alert only.
    def alert_rank(alert: HazardAlert) -> tuple[int, int, float]:
        return (
            severity_order.get(alert.severity, 3),
            type_priority.get(alert.type, 5),
            -(alert.span_miles or 0.0),
        )

    best_by_start: dict[float, HazardAlert] = {}
    for alert in unique_alerts:
        start_key = round(alert.distance_miles or 0.0, 1)
        current_best = best_by_start.get(start_key)
        if current_best is None or alert_rank(alert) < alert_rank(current_best):
            best_by_start[start_key] = alert

    unique_alerts = sorted(best_by_start.values(), key=lambda a: (
        severity_order.get(a.severity, 3),
        round(a.distance_miles or 0, 1),
        type_priority.get(a.type, 5),
        -(a.span_miles or 0),
    ))

    # Apply deterministic hazard IDs and rationale if missing; compute end_mile and sanitize
    for alert in unique_alerts:
        alert.distance_miles = round(max(0.0, alert.distance_miles or 0.0), 1)
        span_used = alert.span_miles if alert.span_miles is not None else cfg["default_span_miles"]
        span_used = sanitize_span(span_used) or 0.0
        alert.span_miles = span_used
        end_mile = alert.distance_miles + span_used
        if total_route_miles is not None:
            end_mile = min(end_mile, max(0.0, total_route_miles))
        alert.end_mile = round(end_mile, 1)
        alert.eta_minutes = compute_eta(alert.distance_miles)
        if not alert.rationale:
            alert.rationale = "generated hazard"
        alert.hazard_id = compute_hazard_id(alert)
        alert.hazard_schema_version = HAZARD_SCHEMA_VERSION

    # Cap total alerts per route (env-driven)
    max_alerts = max(1, cfg.get("max_alerts", 10))
    limited_alerts = unique_alerts[:max_alerts]

    if route_id:
        logger.info(
            "hazard_alerts_generated",
            extra={
                "route_id": route_id,
                "waypoints": len(waypoints_weather),
                "alerts_pre": len(alerts),
                "alerts_merged": len(merged_alerts),
                "alerts_final": len(unique_alerts),
                "alerts_returned": len(limited_alerts),
                "max_alerts": max_alerts,
            },
        )

    sample = limited_alerts[:5]
    logger.info(
        "hazard_alerts_segments_sample",
        extra={
            "total_miles": total_route_miles,
            "total_minutes": total_route_minutes,
            "num_segments": len(limited_alerts),
            "sample": [
                {
                    "start_mile": a.distance_miles,
                    "span_miles": a.span_miles,
                    "eta_minutes": a.eta_minutes,
                    "type": a.type,
                    "level": a.alert_level,
                }
                for a in sample
            ],
        },
    )
    if ALERT_DEBUG:
        logger.info(
            "hazard_alerts_debug",
            extra={
                "total_miles": total_route_miles,
                "total_minutes": total_route_minutes,
                "segments": [
                    {
                        "start_mile": a.distance_miles,
                        "span_miles": a.span_miles,
                        "eta_minutes": a.eta_minutes,
                        "type": a.type,
                        "level": a.alert_level,
                    }
                    for a in limited_alerts
                ],
            },
        )
    if cfg.get("log_detail", 0) > 0:
        for alert in limited_alerts:
            logger.debug(
                "hazard_alert_detail",
                extra={
                    "route_id": route_id,
                    "type": alert.type,
                    "level": alert.alert_level,
                    "road": alert.road_name,
                    "start_miles": alert.distance_miles,
                    "span_miles": alert.span_miles,
                    "hazard_id": alert.hazard_id,
                },
            )
    
    return limited_alerts


def build_geometry_mile_index(encoded_polyline: Optional[str]) -> List[tuple[float, float, float]]:
    """Decode a polyline and return coordinates with cumulative mileposts."""
    if not encoded_polyline:
        return []
    coords = decode_route_polyline(encoded_polyline)
    if len(coords) < 2:
        return []

    index: List[tuple[float, float, float]] = []
    total = 0.0
    prev_lat, prev_lon = coords[0]
    index.append((prev_lat, prev_lon, total))
    for lat, lon in coords[1:]:
        total += haversine_distance(prev_lat, prev_lon, lat, lon)
        index.append((lat, lon, total))
        prev_lat, prev_lon = lat, lon
    return index


def coordinate_at_mile(index: List[tuple[float, float, float]], mile: float) -> Optional[tuple[float, float]]:
    """Interpolate a coordinate at a given mile along a precomputed index."""
    if not index:
        return None
    target = max(0.0, mile)
    for i in range(1, len(index)):
        prev_lat, prev_lon, prev_mile = index[i - 1]
        curr_lat, curr_lon, curr_mile = index[i]
        if target <= curr_mile:
            span = max(curr_mile - prev_mile, 1e-6)
            ratio = (target - prev_mile) / span
            lat = prev_lat + (curr_lat - prev_lat) * ratio
            lon = prev_lon + (curr_lon - prev_lon) * ratio
            return lat, lon
    return (index[-1][0], index[-1][1])


async def hydrate_alert_roads_from_geometry(alerts: List[HazardAlert], geometry_index: List[tuple[float, float, float]]):
    """Populate road names via reverse geocoding at each alert start mile."""
    if not alerts or not geometry_index:
        return

    for alert in alerts:
        coord = coordinate_at_mile(geometry_index, alert.distance_miles or 0.0)
        if not coord:
            continue
        lat, lon = coord
        try:
            road_name = await reverse_geocode(lat, lon)
        except Exception as exc:  # noqa: BLE001
            logger.warning("hazard_reverse_geocode_failed", extra={"error": str(exc)})
            continue
        if not road_name:
            continue

        if not alert.road_name:
            alert.road_name = road_name

        base_title = alert.message or alert.event or alert.headline or alert.type.title() or "Hazard"
        base_title_clean = base_title.strip()
        lower_base = base_title_clean.lower()
        if road_name.lower() not in lower_base:
            alert.message = f"{base_title_clean} on {road_name}"
        else:
            alert.message = base_title_clean

        eta_val = max(alert.eta_minutes or 0, 0)
        alert.countdown_text = f"{alert.message} in {eta_val} minutes"


def build_condition_segments(alerts: List[HazardAlert], *, category: str) -> List[ConditionSegment]:
    """Project hazard alerts into condensed condition bands for road or weather."""
    road_types = {"ice", "whiteout", "snow", "rain", "visibility"}
    weather_types = {"ice", "snow", "whiteout", "wind", "rain", "visibility", "nws", "alert"}
    allowed = road_types if category == "road" else weather_types
    avg_speed_mph = 55.0
    interval = max(1.0, RESAMPLE_MILES)

    def severity_score(alert: HazardAlert) -> int:
        name = (alert.message or alert.event or alert.headline or "").lower()
        desc = (alert.description or alert.full_description or "").lower()
        temp = alert.temp_f
        precip = (alert.precip_type or "").lower() if alert.precip_type else ""
        wind = alert.wind_mph or 0

        if "flood" in name or "flood" in desc:
            return 4
        icy = "ice" in name or "ice" in desc or "freez" in name or "freez" in desc or (temp is not None and temp <= 32 and precip)
        if icy:
            return 3
        if "blizzard" in name or "snow" in name or "snow" in desc:
            return 3 if "blizzard" in name else 2
        if wind > 35:
            return 3
        if "high wind" in name:
            return 3
        if "rain" in name or "shower" in name or "drizzle" in name:
            return 2 if wind > 25 else 1
        return 0

    segments: List[ConditionSegment] = []
    for alert in alerts or []:
        if alert.type not in allowed:
            continue
        start = max(0.0, alert.distance_miles or 0.0)
        span = alert.span_miles or HAZARD_CONFIG.get("default_span_miles", 5.0)
        end = max(start, start + span)
        eta_start = alert.eta_minutes if alert.eta_minutes is not None else int(start / avg_speed_mph * 60)
        eta_end = eta_start + int(span / max(avg_speed_mph, 1e-3) * 60)
        chunk_start = start
        while chunk_start < end - 1e-6:
            chunk_end = min(end, chunk_start + interval)
            chunk_span = max(0.0, chunk_end - chunk_start)
            chunk_eta_start = int((chunk_start / max(avg_speed_mph, 1e-3)) * 60)
            chunk_eta_end = int((chunk_end / max(avg_speed_mph, 1e-3)) * 60)
            segments.append(
                ConditionSegment(
                    type=alert.type,
                    category=category,
                    road_name=alert.road_name or "Unnamed road",
                    start_mile=round(chunk_start, 1),
                    end_mile=round(chunk_end, 1),
                    span_miles=round(chunk_span, 1),
                    eta_start_min=chunk_eta_start,
                    eta_end_min=chunk_eta_end,
                    conditions=alert.message or alert.type,
                    rationale=alert.rationale,
                    driver_action=alert.driver_action or alert.recommendation,
                    severity=str(severity_score(alert)),
                )
            )
            chunk_start = chunk_end

    segments.sort(key=lambda s: s.start_mile)
    return segments

async def find_rest_stops(route_geometry: str, waypoints_weather: List[WaypointWeather]) -> List[RestStop]:
    """Find rest stops, gas stations along the route with weather at arrival."""
    rest_stops = []
    if not route_geometry:
        return rest_stops
    route_coords = decode_route_polyline(route_geometry)
    
    # Sample points along route (every ~75 miles)
    total_points = len(route_coords)
    sample_interval = max(1, total_points // 5)
    
    for i in range(sample_interval, total_points - sample_interval, sample_interval):
        lat, lon = route_coords[i]
        
        # Calculate approximate distance and ETA
        approx_distance = (i / total_points) * (waypoints_weather[-1].waypoint.distance_from_start or 100)
        approx_eta = int(approx_distance / 55 * 60)
        
        try:
            pois = await get_providers().geocode.search_pois(lat, lon, "rest stop gas station", limit=2)
            for poi in pois[:1]:
                # Find nearest waypoint weather
                weather_desc = "Unknown"
                temp = None
                for wp in waypoints_weather:
                    if wp.weather and abs(wp.waypoint.distance_from_start - approx_distance) < 30:
                        weather_desc = wp.weather.conditions or "Clear"
                        temp = wp.weather.temperature
                        break

                recommendation = "Good rest stop option"
                if temp and temp > 85:
                    recommendation = "Cool down and hydrate here"
                elif "rain" in weather_desc.lower():
                    recommendation = "Wait out the rain here"
                elif "clear" in weather_desc.lower() or "sunny" in weather_desc.lower():
                    recommendation = "Good weather - stretch your legs!"

                rest_stops.append(RestStop(
                    name=poi.get('name', 'Rest Stop'),
                    type=poi.get('type', 'rest_area'),
                    lat=poi.get('lat', lat),
                    lon=poi.get('lon', lon),
                    distance_miles=round(approx_distance, 1),
                    eta_minutes=approx_eta,
                    weather_at_arrival=weather_desc,
                    temperature_at_arrival=temp,
                    recommendation=recommendation
                ))
        except Exception as e:
            logger.error(f"Error finding rest stops: {e}")
            
    return rest_stops[:5]

def generate_trucker_warnings(waypoints_weather: List[WaypointWeather], vehicle_height_ft: Optional[float] = None) -> List[str]:
    """Generate trucker-specific warnings for high-profile vehicles."""
    warnings: List[str] = []

    if vehicle_height_ft is None:
        vehicle_height_ft = 13.5

    def parse_wind(speed_str: Optional[str]) -> int:
        if not speed_str:
            return 0
        matches = re.findall(r"\d+", speed_str)
        if not matches:
            return 0
        try:
            return max(int(m) for m in matches)
        except Exception:
            return 0

    route_points = [
        {"lat": wp.waypoint.lat, "lon": wp.waypoint.lon}
        for wp in waypoints_weather
        if wp.waypoint and wp.waypoint.lat is not None and wp.waypoint.lon is not None
    ]

    # Bridge warnings from static DB are superseded by structured OSM alerts.
    # Keep only weather-context strings (wind, snow, fog, ice).

    for wp in waypoints_weather:
        if not wp.weather:
            continue

        distance = wp.waypoint.distance_from_start or 0
        location = wp.waypoint.name or f"Mile {int(distance)}"

        wind_speed = parse_wind(wp.weather.wind_speed)
        forecast = (wp.weather.conditions or "").lower()
        temp = wp.weather.temperature or 0

        if "snow" in forecast or "blizzard" in forecast:
            warnings.append(f"❄️ Snow at {location} - Chain requirements may be in effect")

        if temp <= 32:
            warnings.append(f"🌉 Freezing temps at {location} - Bridge decks may be icy")

        if wind_speed > 35:
            warnings.append(f"⚠️ DANGER: {wind_speed} mph winds at {location} - Consider stopping")
        elif wind_speed > 25:
            warnings.append(f"💨 High winds at {location} - High crosswind risk")
        elif wind_speed > 20:
            warnings.append(f"💨 Winds at {location} - Moderate crosswind")

        if "fog" in forecast or "mist" in forecast:
            warnings.append(f"🌫️ Fog at {location} - Reduced visibility")

    unique: List[str] = []
    seen = set()
    for warning in warnings:
        key = warning.split(" - ")[0]
        if key in seen:
            continue
        seen.add(key)
        unique.append(warning)

    return unique

def calculate_optimal_departure(origin: str, destination: str, waypoints_weather: List[WaypointWeather], base_departure: datetime) -> Optional[DepartureWindow]:
    """Calculate optimal departure window based on weather patterns."""
    # Analyze current conditions
    current_hazards = 0
    current_conditions = []
    
    for wp in waypoints_weather:
        if wp.weather:
            conditions = (wp.weather.conditions or "").lower()
            if any(bad in conditions for bad in ["rain", "storm", "snow", "fog"]):
                current_hazards += 1
                current_conditions.append(wp.weather.conditions)
        current_hazards += len(wp.alerts)
    
    # Calculate current safety score
    safety = calculate_safety_score(waypoints_weather, "car")
    
    # Generate recommendation
    if current_hazards == 0 and safety.overall_score >= 80:
        recommendation = "✅ Current departure time is optimal - clear conditions expected"
        conditions_summary = "Good driving conditions throughout your route"
    elif current_hazards <= 2 and safety.overall_score >= 60:
        recommendation = "👍 Acceptable conditions - drive with caution"
        conditions_summary = f"Some weather: {', '.join(list(set(current_conditions))[:2]) if current_conditions else 'Minor concerns'}"
    else:
        # Suggest waiting
        recommendation = "⏰ Consider departing 2-3 hours later for improved conditions"
        conditions_summary = f"Current concerns: {', '.join(list(set(current_conditions))[:3]) if current_conditions else 'Weather alerts active'}"
    
    # Calculate estimated arrival
    total_duration = waypoints_weather[-1].waypoint.eta_minutes if waypoints_weather else 120
    arrival_time = base_departure + timedelta(minutes=total_duration)
    
    return DepartureWindow(
        departure_time=base_departure.isoformat(),
        arrival_time=arrival_time.isoformat(),
        safety_score=safety.overall_score,
        hazard_count=current_hazards,
        recommendation=recommendation,
        conditions_summary=conditions_summary
    )

def _weather_is_missing(weather: Optional[WeatherData]) -> bool:
    """Return True when provider returned no usable weather data."""
    if not weather:
        return True
    fields = [
        weather.temperature,
        weather.wind_speed,
        weather.conditions,
        weather.icon,
        weather.humidity,
    ]
    return all(v in (None, "", []) for v in fields)


# Event types that are categorically not about roadway conditions — marine/beach/boating
# hazards NWS also issues for the same coastal zones a road can pass through. Excluded only
# from driving-risk calculations (derive_road_condition, hazard exposure scoring); never
# stripped from the raw alerts list used elsewhere (e.g. the alerts tab), and never applied
# to genuinely road-relevant products like Coastal Flood/Flash Flood/Tornado/Severe
# Thunderstorm/High Wind alerts, which remain fully scored (including when zone-only/
# unconfirmed — uncertainty is preserved there, not discarded).
MARINE_ONLY_EVENT_TYPES = {
    "rip current statement",
    "marine weather statement",
    "small craft advisory",
    "small craft advisory for winds",
    "small craft advisory for hazardous seas",
    "small craft advisory for rough bar",
    "gale warning",
    "storm warning",
    "hazardous seas warning",
    "hazardous seas watch",
    "beach hazards statement",
    "surf advisory",
    "special marine warning",
    "marine dense fog advisory",
}


def is_road_relevant_alert(event: Optional[str]) -> bool:
    """True unless the event is a categorically marine/beach-only product (see
    MARINE_ONLY_EVENT_TYPES). Defaults to True for unknown/missing event text — never
    silently excludes a hazard just because its type wasn't recognized."""
    return (event or "").strip().lower() not in MARINE_ONLY_EVENT_TYPES


_VALID_HAZARD_GEOMETRY_TYPES = {"Polygon", "MultiPolygon"}


def _sanitize_hazard_geometry(raw_geometry: Optional[Dict[str, Any]], exposure_method: str) -> Optional[Dict[str, Any]]:
    """Returns raw_geometry unchanged only when it is safe to show on the map as a confirmed
    on-route warning area; otherwise returns None (frontend renders without it, never crashes).

    Never attaches geometry for a zone-only/uncertain hazard — a warning-zone overlap must
    never be presented as a confirmed polygon intersection with this specific route, even if
    the alert happens to carry some geometry. Validates GeoJSON type and coordinate structure
    via the same Shapely parser already used for scoring (services.weather_exposure_service.
    parse_alert_geometry) — reused here, not reimplemented, so both call sites agree on what
    counts as "valid" and no new geometry-parsing code path is introduced."""
    if exposure_method != "polygon_intersection":
        return None
    if not raw_geometry or not isinstance(raw_geometry, dict):
        return None
    if raw_geometry.get("type") not in _VALID_HAZARD_GEOMETRY_TYPES:
        return None
    if weather_exposure.parse_alert_geometry(raw_geometry) is None:
        return None
    return raw_geometry


def derive_road_condition(weather: Optional[WeatherData], alerts: List[WeatherAlert]) -> RoadCondition:
    """Derive road surface condition from NWS weather + alerts (hierarchy order)."""
    if _weather_is_missing(weather):
        return RoadCondition(
            condition="out_of_coverage",
            severity=0,
            label="OUT OF COVERAGE",
            icon="📡",
            color="#6b7280",
            description="No provider coverage for this segment",
            recommendation="Coverage limited here; drive with normal caution",
        )

    temp = weather.temperature or 50
    conditions = (weather.conditions or "").lower()
    wind_str = weather.wind_speed or "0 mph"

    try:
        wind_matches = re.findall(r"\d+", wind_str)
        wind_speed = max(int(m) for m in wind_matches) if wind_matches else 0
    except Exception:
        wind_speed = 0

    alert_text = " ".join(
        [(a.event or "") + " " + (a.headline or "") for a in alerts if is_road_relevant_alert(a.event)]
    ).lower()

    # Flood classification: NWS issues distinct product tiers (Watch = possible,
    # Warning/Emergency = occurring or imminent, Advisory = minor) and none of them
    # are a ground-truth confirmation that a specific road is flooded — NWS alerts
    # are zone-level forecasts, not road-closure data. This system has no DOT/511 or
    # similar closure feed, so "confirmed road flooding" / "verified closures" are
    # intentionally not claimed anywhere below; only the NWS product tier is reported.
    if "flood warning" in alert_text or "flood emergency" in alert_text:
        return RoadCondition(
            condition="flooded",
            severity=4,
            label="FLOOD WARNING",
            icon="🌊",
            color="#dc2626",
            description="NWS Flood Warning in effect — flooding is occurring or imminent in this area",
            recommendation="🚫 Avoid low-lying roads and water on roadways; seek an alternate route if possible",
        )

    if "flood watch" in alert_text:
        return RoadCondition(
            condition="flood_watch",
            severity=2,
            label="FLOOD WATCH",
            icon="🌧️",
            color="#f59e0b",
            description="NWS Flood Watch in effect — flooding is possible but not yet confirmed",
            recommendation="⚠️ Monitor conditions; avoid low-lying roads if flooding develops",
        )

    if "flood advisory" in alert_text:
        return RoadCondition(
            condition="flood_advisory",
            severity=1,
            label="FLOOD ADVISORY",
            icon="🌦️",
            color="#60a5fa",
            description="NWS Flood Advisory in effect — minor flooding possible",
            recommendation="Use normal caution; watch for standing water",
        )

    if "flood" in alert_text:
        # Catch-all for flood-related NWS products that don't match a named tier above
        # (e.g. Flood Statement, Hydrologic Outlook mentioning flooding) — never silently
        # dropped, but never overclaimed as confirmed/imminent without more specific wording.
        return RoadCondition(
            condition="flood_watch",
            severity=2,
            label="FLOOD ALERT",
            icon="🌧️",
            color="#f59e0b",
            description="NWS flood-related alert in effect — check local conditions",
            recommendation="⚠️ Monitor conditions; avoid low-lying roads if flooding develops",
        )

    if any(k in alert_text for k in ["ice", "freezing"]):
        return RoadCondition(
            condition="icy",
            severity=3,
            label="ICY",
            icon="🧊",
            color="#ef4444",
            description="Ice risk from active NWS alert",
            recommendation="⚠️ Dangerous icing possible; reduce speed and avoid bridges if possible",
        )

    precip_keywords = ["rain", "drizzle", "storm", "snow", "sleet", "freezing", "ice"]
    has_precip = any(k in conditions for k in precip_keywords)

    if temp <= 32 and has_precip:
        return RoadCondition(
            condition="icy",
            severity=3,
            label="ICY ROADS",
            icon="🧊",
            color="#ef4444",
            description=f"Freezing conditions {temp}°F with precipitation",
            recommendation="⚠️ Black ice likely; slow to 25 mph on bridges",
        )

    if "snow" in conditions or "blizzard" in conditions:
        severity = 3 if "heavy" in conditions or "blizzard" in conditions else 2
        return RoadCondition(
            condition="snow_covered",
            severity=severity,
            label="SNOW",
            icon="❄️",
            color="#93c5fd",
            description=f"Snow expected ({conditions})",
            recommendation="Reduce speed 50% and increase following distance",
        )

    if 32 < temp <= 36:
        return RoadCondition(
            condition="slippery",
            severity=2,
            label="SLIPPERY",
            icon="⚠️",
            color="#f59e0b",
            description=f"Near-freezing {temp}°F",
            recommendation="Watch bridges/overpasses for refreeze",
        )

    if any(k in conditions for k in ["fog", "mist", "smoke"]):
        return RoadCondition(
            condition="low_visibility",
            severity=2,
            label="LOW VIS",
            icon="🌫️",
            color="#9ca3af",
            description="Reduced visibility",
            recommendation="Use low beams and slow down",
        )

    if wind_speed > 35:
        return RoadCondition(
            condition="dangerous_wind",
            severity=3,
            label="HIGH WIND",
            icon="💨",
            color="#8b5cf6",
            description=f"Winds {wind_speed} mph",
            recommendation="High-profile vehicles should consider stopping",
        )

    if any(k in conditions for k in ["rain", "shower", "drizzle", "storm"]):
        severity = 2 if "heavy" in conditions or "storm" in conditions else 1
        return RoadCondition(
            condition="wet",
            severity=severity,
            label="WET",
            icon="💧",
            color="#3b82f6",
            description=f"Wet roads - {conditions or 'rain'}",
            recommendation="Headlights on; increase following distance",
        )

    return RoadCondition(
        condition="dry",
        severity=0,
        label="DRY",
        icon="✓",
        color="#22c55e",
        description=f"Good conditions - {temp}°F, {conditions or 'Clear'}",
        recommendation="Normal driving conditions",
    )

async def get_turn_by_turn_directions(origin_coords: tuple, dest_coords: tuple, waypoints_weather: List[WaypointWeather], route: Optional[Dict[str, Any]] = None) -> List[TurnByTurnStep]:
    """Get turn-by-turn directions with road conditions, from the given route or else from Mapbox."""
    steps = []
    if route is None and not MAPBOX_ACCESS_TOKEN:
        logger.warning("Turn-by-turn skipped: MAPBOX_ACCESS_TOKEN missing")
        return steps
    if not origin_coords or not dest_coords:
        logger.warning("Turn-by-turn skipped: origin/destination missing")
        return steps

    def normalize_coords(val) -> Optional[tuple]:
        try:
            # dict with lat/lon or lat/lng
            if isinstance(val, dict):
                lat = val.get("lat") or val.get("latitude")
                lon = val.get("lon") or val.get("lng") or val.get("longitude")
                if lat is not None and lon is not None:
                    return float(lat), float(lon)
            # list/tuple [lat, lon]
            if isinstance(val, (list, tuple)) and len(val) >= 2:
                return float(val[0]), float(val[1])
        except Exception:
            return None
        return None

    origin_norm = normalize_coords(origin_coords)
    dest_norm = normalize_coords(dest_coords)
    if not origin_norm or not dest_norm:
        logger.warning("Turn-by-turn skipped: unable to normalize coords", extra={"origin": origin_coords, "dest": dest_coords})
        return steps
    origin_lat, origin_lon = origin_norm
    dest_lat, dest_lon = dest_norm
    
    def _haversine_miles(lat1, lon1, lat2, lon2):
        R = 3958.8
        from math import radians, sin, cos, asin, sqrt
        dlat = radians(lat2 - lat1)
        dlon = radians(lon2 - lon1)
        a = sin(dlat/2)**2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlon/2)**2
        return 2 * R * asin(sqrt(a))

    def _build_synthetic_steps(route_geom: Optional[str], total_miles: float, *, interval_miles: float, road_name: str, avg_speed_mph: float) -> List[TurnByTurnStep]:
        if not route_geom or total_miles <= 0:
            return []
        try:
            coords = decode_route_polyline(route_geom)
        except Exception:
            return []
        if len(coords) < 2:
            return []
        # cumulative distances along polyline
        cum = [0.0]
        for i in range(1, len(coords)):
            miles = _haversine_miles(coords[i-1][0], coords[i-1][1], coords[i][0], coords[i][1])
            cum.append(cum[-1] + miles)
        total_poly_miles = cum[-1] if cum else 0.0
        if total_poly_miles <= 0:
            return []

        targets = []
        d = 0.0
        while d < total_miles:
            targets.append(d)
            d += interval_miles
        targets.append(total_miles)

        synth_steps = []
        for i in range(len(targets)-1):
            start_t = targets[i]
            end_t = targets[i+1]
            segment_miles = max(0.0, end_t - start_t)
            duration_minutes = max(1, int((segment_miles / max(avg_speed_mph, 1e-3)) * 60))
            synth_steps.append(TurnByTurnStep(
                instruction="Continue",
                distance_miles=round(segment_miles, 2),
                duration_minutes=duration_minutes,
                road_name=road_name or "Unnamed road",
                maneuver="straight",
                road_condition=None,
                weather_at_step=None,
                temperature=None,
                has_alert=False,
                start_distance_miles=round(start_t, 2),
                end_distance_miles=round(end_t, 2),
            ))
        return synth_steps

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            coords_str = f"{origin_lon},{origin_lat};{dest_lon},{dest_lat}"
            url = f"https://api.mapbox.com/directions/v5/mapbox/driving/{coords_str}"
            params = {
                "access_token": MAPBOX_ACCESS_TOKEN,
                "steps": "true",
                "geometries": "polyline6",
                "overview": "full",
            }

            given = route is not None
            if not given:
                resp = await client.get(url, params=params)
                data = resp.json() if resp else {}
                api_code = data.get("code") or resp.status_code

                if resp.status_code != 200 or api_code != "Ok":
                    logger.warning(
                        "Turn-by-turn Mapbox error code=%s status=%s message=%s",
                        api_code,
                        getattr(resp, "status_code", None),
                        data.get("message"),
                    )
                    return steps

                if not data.get('routes'):
                    logger.warning("Turn-by-turn: no routes returned")
                    return steps

                route = data['routes'][0]
            legs = route.get('legs', [])
            steps_count = sum(len(leg.get('steps', []) or []) for leg in legs)
            route_distance_m = route.get('distance', 0) or 0
            route_distance_miles = route_distance_m / 1609.344 if route_distance_m else 0.0
            route_duration_s = route.get('duration') or 0.0
            avg_speed_mph = 55.0
            if route_distance_miles > 0 and route_duration_s > 0:
                avg_speed_mph = max(10.0, route_distance_miles / (route_duration_s / 3600))

            primary_road_name = None

            cumulative_distance = 0.0

            for leg in legs:
                for step in leg.get('steps', []):
                    distance_mi = max(0.0, step.get('distance', 0) / 1609.344)  # meters to miles
                    duration_min = step.get('duration', 0) / 60  # seconds to minutes
                    start_distance = max(0.0, cumulative_distance)
                    end_distance = start_distance + distance_mi
                    cumulative_distance = end_distance
                    
                    maneuver = step.get('maneuver', {})
                    instruction = maneuver.get('instruction', 'Continue')
                    maneuver_type = maneuver.get('type', 'straight')
                    
                    # Get road name
                    candidates = [step.get('name'), step.get('ref'), step.get('destinations'), maneuver.get('instruction'), "Unnamed road"]
                    road_name = next((c for c in candidates if c), "Unnamed road")
                    if not primary_road_name and road_name:
                        primary_road_name = road_name
                    
                    # Find nearest waypoint for weather/road condition
                    road_condition = None
                    weather_desc = None
                    temperature = None
                    has_alert = False
                    
                    midpoint_distance = (start_distance + end_distance) / 2
                    for wp in waypoints_weather:
                        if wp.waypoint.distance_from_start is not None and abs(wp.waypoint.distance_from_start - midpoint_distance) < 30:
                            if wp.weather:
                                road_condition = derive_road_condition(wp.weather, wp.alerts)
                                weather_desc = wp.weather.conditions
                                temperature = wp.weather.temperature
                            has_alert = len(wp.alerts) > 0
                            break
                    
                    # Only add significant steps (> 0.1 miles or has maneuver)
                    if distance_mi > 0.1 or maneuver_type not in ['straight', 'new name']:
                        steps.append(TurnByTurnStep(
                            instruction=instruction,
                            distance_miles=round(distance_mi, 1),
                            duration_minutes=round(duration_min),
                            road_name=road_name,
                            maneuver=maneuver_type,
                            road_condition=road_condition,
                            weather_at_step=weather_desc,
                            temperature=temperature,
                            has_alert=has_alert,
                            start_distance_miles=round(start_distance, 2),
                            end_distance_miles=round(end_distance, 2)
                        ))

            synthetic_steps = []
            synthetic_count = 0
            # A given route's real turns are kept: "Continue" rows would hide the detour round a low bridge.
            low_resolution = not given and route_distance_m > 50000 and steps_count < MIN_STEPS_FOR_NATIVE
            if low_resolution:
                synthetic_steps = _build_synthetic_steps(
                    route.get('geometry'),
                    route_distance_miles,
                    interval_miles=RESAMPLE_MILES,
                    road_name=primary_road_name or (legs[0].get('summary') if legs else "Route"),
                    avg_speed_mph=avg_speed_mph,
                )
                synthetic_count = len(synthetic_steps)
                if synthetic_steps:
                    steps = synthetic_steps

            logger.info(
                "MAPBOX_TBT steps_count=%s synthetic_steps_count=%s legs=%s route_distance_m=%s low_resolution=%s",
                steps_count,
                synthetic_count,
                len(legs),
                route_distance_m,
                low_resolution,
            )

    except httpx.TimeoutException:
        logger.warning("Turn-by-turn directions timeout")
    except Exception as e:  # noqa: BLE001
        logger.warning("Turn-by-turn directions error", exc_info=e)
    
    return steps  # keep all steps (synthetic already sized)

def analyze_route_conditions(waypoints_weather: List[WaypointWeather]) -> tuple:
    """Analyze all road conditions along route and determine if reroute is needed."""
    all_conditions = []
    worst_severity = 0
    worst_condition = "dry"
    reroute_needed = False
    reroute_reason = None
    coverage_gaps_segments = 0
    coverage_gap_miles = 0.0

    # Precompute distances to estimate gap miles
    distances = [wp.waypoint.distance_from_start for wp in waypoints_weather]

    for idx, wp in enumerate(waypoints_weather):
        road_cond = derive_road_condition(wp.weather, wp.alerts)
        all_conditions.append(road_cond)

        if road_cond.condition == "out_of_coverage":
            coverage_gaps_segments += 1
            # Estimate span to next point to approximate coverage gap mileage
            if idx + 1 < len(waypoints_weather):
                curr = wp.waypoint.distance_from_start or 0.0
                nxt = distances[idx + 1] if distances[idx + 1] is not None else curr
                span = max(0.0, (nxt or curr) - curr)
                coverage_gap_miles += span
        elif road_cond.severity > worst_severity:
            worst_severity = road_cond.severity
            worst_condition = road_cond.condition

        # Check if reroute should be recommended
        if road_cond.severity >= 3:
            reroute_needed = True
            if not reroute_reason:
                location = wp.waypoint.name or f"Mile {int(wp.waypoint.distance_from_start or 0)}"
                reroute_reason = f"{road_cond.label} conditions at {location} - {road_cond.description}"

    # Generate summary
    condition_counts = {}
    for c in all_conditions:
        if c.condition not in {"dry", "out_of_coverage"}:
            condition_counts[c.label] = condition_counts.get(c.label, 0) + 1

    total_segments = len(all_conditions) or 1
    coverage_majority = coverage_gaps_segments > (total_segments / 2)

    if coverage_majority or (coverage_gaps_segments and not condition_counts):
        summary = f"⚠️ Limited hazard coverage: {coverage_gaps_segments} segments out of provider coverage."
    elif not condition_counts:
        summary = "✅ Good road conditions expected throughout your route"
    else:
        summary_parts = [f"{count} segments with {label}" for label, count in condition_counts.items()]
        if coverage_gaps_segments:
            summary_parts.append(f"coverage gaps: {coverage_gaps_segments} segments")
        summary = f"⚠️ Road hazards detected: {', '.join(summary_parts)}"

    return summary, worst_condition, reroute_needed, reroute_reason, coverage_gaps_segments, round(coverage_gap_miles, 1)


def _alt_route_distance_duration(alt: Dict[str, Any]) -> tuple:
    """Convert a provider alternate-route dict to (distance_miles, duration_minutes), matching the
    unit convention already used for the primary route (demo/test fixtures store miles/minutes;
    prod Mapbox returns meters/seconds)."""
    raw_distance = alt.get("distance") or 0.0
    raw_duration = alt.get("duration") or 0.0
    if ROUTECAST_MODE in {"demo", "test"}:
        distance_miles = raw_distance
        duration_minutes = int(round(raw_duration))
    else:
        distance_miles = raw_distance / 1609.344 if raw_distance else 0.0
        duration_minutes = int(round(raw_duration / 60)) if raw_duration else 0
    return round(distance_miles, 1), duration_minutes


def _alt_route_sample_interval(distance_miles: float, max_points: int = ALT_ROUTE_MAX_SAMPLE_POINTS) -> float:
    """Spread up to max_points samples evenly across the FULL route length. A fixed interval
    would under-sample short trips (only start/end) and silently truncate long trips to just
    their first N*interval miles, missing hazards later in the trip. max_points is now
    adaptive per-route (see weather_exposure.allocate_sample_budgets) rather than a single
    fixed constant for every trip length."""
    if distance_miles <= 0:
        return ALT_ROUTE_MIN_SAMPLE_INTERVAL_MILES
    spread = distance_miles / max(1, max_points - 1)
    return max(ALT_ROUTE_MIN_SAMPLE_INTERVAL_MILES, spread)


def _minutes_from_departure(timestamp: Optional[str], departure_time: datetime) -> Optional[float]:
    """Parses an NWS onset/expires ISO timestamp into minutes-from-departure. None on any
    missing/malformed input — callers must treat None as 'unknown timing', never as 'now'."""
    if not timestamp:
        return None
    try:
        ts = datetime.fromisoformat(timestamp.replace("Z", "+00:00")).replace(tzinfo=None)
    except Exception:
        return None
    return (ts - departure_time.replace(tzinfo=None)).total_seconds() / 60.0


def _pick_eta_weather(weather: Optional[WeatherData], eta_minutes: Optional[float], departure_time: datetime) -> tuple:
    """Select the embedded hourly-forecast period closest to the waypoint's estimated arrival time,
    instead of scoring every waypoint against "right now" conditions regardless of when the driver
    will actually be there. Returns (effective_weather, forecast_horizon_limited); the horizon flag
    is True when the closest available period is still over an hour away from the real ETA (the
    embedded forecast window is short), so callers can treat that point's weather as approximate."""
    if not weather or not weather.hourly_forecast:
        return weather, False

    target = (departure_time + timedelta(minutes=eta_minutes or 0)).replace(tzinfo=None)
    best = None
    best_delta = None
    for period in weather.hourly_forecast:
        try:
            period_time = datetime.fromisoformat((period.time or "").replace("Z", "+00:00")).replace(tzinfo=None)
        except Exception:
            continue
        delta = abs((period_time - target).total_seconds())
        if best_delta is None or delta < best_delta:
            best_delta = delta
            best = period

    if best is None:
        return weather, False

    horizon_limited = best_delta is not None and best_delta > 3600
    adjusted = weather.model_copy(update={
        "temperature": best.temperature,
        "conditions": best.conditions,
        "wind_speed": best.wind_speed,
    })
    return adjusted, horizon_limited


async def _fetch_point_weather_and_alerts(lat: float, lon: float, semaphore: "asyncio.Semaphore") -> tuple:
    """Fetch weather + alerts for one point, bounded by a shared concurrency semaphore."""
    async with semaphore:
        weather = await get_noaa_weather(lat, lon)
        alerts, alerts_status = await get_noaa_alerts(lat, lon)
    return weather, alerts, alerts_status


async def evaluate_route_weather_risk(
    route_index: int,
    route_geometry: str,
    distance_miles: float,
    duration_minutes: int,
    departure_time: datetime,
    vehicle_type: str,
    bridge_alerts_enabled: bool,
    vehicle_height_ft: Optional[float],
    known_bridge_alerts: Optional[List[Dict[str, Any]]] = None,
    sample_budget: Optional[int] = None,
) -> RouteWeatherRisk:
    """Independently evaluate weather/alert/bridge exposure for one candidate route (Smart Weather
    Rerouting Phase 1 + Phase 3 exposure comparison), using the SAME methodology for every
    candidate route — including the primary — so comparisons are apples-to-apples. NOAA caching
    is reused automatically for overlapping segments between the primary route and its alternates.

    sample_budget: how many NWS fetch points this route gets (see weather_exposure.
    allocate_sample_budgets, computed once across all routes in a request). Falls back to the
    original fixed ALT_ROUTE_MAX_SAMPLE_POINTS when not provided (e.g. direct unit-test calls).

    known_bridge_alerts: pass the already-fetched bridge-clearance result for THIS EXACT route
    geometry only when that earlier check genuinely succeeded (never on failure/timeout), to avoid
    a redundant Overpass round-trip. Leave None (the default) to always perform a fresh, independent
    check — this is required for every alternate route, which has no prior result to reuse."""

    async def _run() -> RouteWeatherRisk:
        budget = sample_budget or ALT_ROUTE_MAX_SAMPLE_POINTS
        interval = _alt_route_sample_interval(distance_miles, max_points=budget)
        sample_wps = extract_waypoints_from_route(
            route_geometry, interval_miles=interval, departure_time=departure_time
        )
        sample_wps = sample_wps[:budget] if sample_wps else []

        if not sample_wps:
            # risk_score=0 here is a non-meaningful placeholder, never a real evaluation —
            # risk_level="unknown" (not "extreme") is the authoritative signal every consumer
            # must check via `uncertain` before reading risk_score/risk_level at all.
            return RouteWeatherRisk(
                route_index=route_index,
                distance_miles=distance_miles,
                duration_minutes=duration_minutes,
                risk_score=0,
                risk_level="unknown",
                vehicle_restriction_checked=not bridge_alerts_enabled,
                uncertain=True,
                uncertainty_reason="Unable to sample route geometry for weather evaluation.",
                summary="Insufficient route data to evaluate weather risk.",
                raw_risk_penalty=100.0,
            )

        semaphore = asyncio.Semaphore(ALT_ROUTE_WAYPOINT_CONCURRENCY)
        results = await asyncio.gather(
            *[_fetch_point_weather_and_alerts(wp.lat, wp.lon, semaphore) for wp in sample_wps],
            return_exceptions=True,
        )

        waypoints_weather: List[WaypointWeather] = []
        data_incomplete = False
        eta_adjusted = False
        forecast_horizon_limited = False
        seen_alerts: Dict[str, WeatherAlert] = {}
        for wp, result in zip(sample_wps, results):
            if isinstance(result, Exception):
                data_incomplete = True
                waypoints_weather.append(WaypointWeather(waypoint=wp, weather=None, alerts=[], alerts_status="error"))
                continue
            weather, alerts, alerts_status = result
            if alerts_status != "ok":
                data_incomplete = True
            # A clean "ok" alerts fetch does not guarantee weather succeeded too (e.g. NWS
            # points lookup can return without a usable forecast for a given coordinate).
            # Treat that as incomplete data as well — never let a missing data point silently
            # score as "good conditions" just because calculate_safety_score skips it.
            if weather is None:
                data_incomplete = True
            adjusted_weather, horizon_limited = _pick_eta_weather(weather, wp.eta_minutes, departure_time)
            if adjusted_weather is not weather:
                eta_adjusted = True
            if horizon_limited:
                forecast_horizon_limited = True
            waypoints_weather.append(WaypointWeather(waypoint=wp, weather=adjusted_weather, alerts=alerts, alerts_status=alerts_status))
            # Dedup by alert id across every sample point on THIS route — the same NWS
            # alert commonly appears at several consecutive points along its zone/polygon,
            # and must be measured/scored exactly once, not once per point it happened to
            # be fetched at (the old flat per-point penalty double-counted this).
            for a in alerts:
                if a.id not in seen_alerts:
                    seen_alerts[a.id] = a

        # Phase 3: real geometric exposure against the FULL decoded route (not the sparse
        # fetch points above) — see services/weather_exposure_service.py for why Shapely
        # line/polygon intersection (not vertex sampling) and real haversine mileage
        # (not Shapely's normalized project()) are both required for correctness.
        full_coords = decode_route_polyline(route_geometry)
        if len(full_coords) < 2:
            data_incomplete = True

        alert_dicts = [
            {
                "id": a.id,
                "event": a.event,
                "severity": a.severity,
                "urgency": a.urgency,
                "geometry": a.geometry,
                "onset_minutes": _minutes_from_departure(a.onset, departure_time),
                "expires_minutes": _minutes_from_departure(a.expires, departure_time),
            }
            for a in seen_alerts.values()
            if is_road_relevant_alert(a.event)
        ]
        hazard_results = (
            weather_exposure.compute_hazard_exposure_for_route(
                full_coords, alert_dicts, eta_minutes_fn=lambda mile: float(calculate_eta(mile))
            )
            if len(full_coords) >= 2
            else []
        )

        # Weather-condition-only sub-score (precipitation wording/wind/temperature). This is a
        # Smart-Weather-Rerouting-ONLY calculation (services.weather_exposure_service) — it does
        # NOT touch the always-on calculate_safety_score() used elsewhere (legacy safety_score
        # field, reroute_recommended) which stays exactly as it was for existing clients. The old
        # approach (reusing calculate_safety_score here too) applied a flat per-SAMPLE-POINT
        # penalty for any rain/storm mention with no distance-awareness or dedup, so an ordinary
        # "Chance Showers And Thunderstorms" forecast persisting across 7-8 points (common) added
        # up to 105-120 points and saturated every route to 0. The new calculation instead
        # allocates each sample a real mile-share of the route and reuses the same concave,
        # never-flat-capped exposure scaling already used for NWS alert polygons.
        alert_covered_ranges = [
            (run.entry_mile, run.exit_mile)
            for h in hazard_results
            if h.exposure_method == "polygon_intersection"
            and h.temporally_relevant
            and h.weight >= weather_exposure.ALERT_DANGEROUS_WEIGHT_THRESHOLD
            for run in h.runs
        ]
        vehicle_cfg = VEHICLE_TYPES.get(vehicle_type, VEHICLE_TYPES["car"])
        ambient_samples = [
            {
                "mile": wpw.waypoint.distance_from_start or 0.0,
                "temp": wpw.weather.temperature if wpw.weather else None,
                "wind_speed": wpw.weather.wind_speed if wpw.weather else None,
                "conditions": wpw.weather.conditions if wpw.weather else None,
                "missing": wpw.weather is None,
            }
            for wpw in waypoints_weather
        ]
        ambient_result = weather_exposure.compute_ambient_weather_exposure(
            ambient_samples,
            distance_miles,
            alert_covered_ranges=alert_covered_ranges,
            wind_sensitivity=vehicle_cfg["wind_sensitivity"],
            ice_sensitivity=vehicle_cfg["ice_sensitivity"],
            visibility_sensitivity=vehicle_cfg["visibility_sensitivity"],
        )
        ambient_penalty = ambient_result.raw_penalty

        hazard_penalty = sum(h.scaled_penalty for h in hazard_results)
        raw_risk_penalty = ambient_penalty + hazard_penalty  # UNCLAMPED — used for saturated-score comparisons
        risk_score = max(0, min(100, int(round(100 - raw_risk_penalty))))
        if risk_score >= 80:
            risk_level = "low"
        elif risk_score >= 60:
            risk_level = "moderate"
        elif risk_score >= 40:
            risk_level = "high"
        else:
            risk_level = "extreme"
        # Display-only floor: a confirmed, reliably-measured overlap with a severe/extreme
        # hazard must never show as "Low" risk, regardless of how small its numeric
        # penalty is. risk_score itself (route comparison/recommendation) is untouched.
        risk_level = weather_exposure.apply_confirmed_hazard_risk_level_floor(risk_level, hazard_results)

        route_summary, worst_condition, _reroute_needed, _reroute_reason, _gaps, _gap_miles = analyze_route_conditions(waypoints_weather)
        severe = ambient_result.has_dangerous_tier or any(
            h.severity in ("Extreme", "Severe") and h.temporally_relevant for h in hazard_results
        )
        hazard_count = len(hazard_results)

        # Coverage-gap honesty check (independent of individual fetch success/failure): even
        # if every fetch succeeded, anchors spaced wider than the warn threshold could still
        # hide a hazard between them — more sampling that is still too sparse must not be
        # read as proof the route is clean.
        gap_miles = weather_exposure.coverage_gap_miles(distance_miles, len(sample_wps))
        coverage_gap_too_wide = gap_miles > weather_exposure.COVERAGE_GAP_WARN_MILES

        vehicle_restriction_checked = True
        vehicle_restriction_blocked = False
        if bridge_alerts_enabled:
            if known_bridge_alerts is not None:
                # Reuse a confirmed-successful prior check for this exact route instead of
                # re-querying Overpass. Only ever set when that earlier call actually succeeded —
                # a failed/missing check is never passed in, so it can never masquerade as a pass.
                vehicle_restriction_checked = True
                vehicle_restriction_blocked = any((a.get("margin_ft", 1.0) < 0) for a in known_bridge_alerts)
            else:
                vehicle_restriction_checked = False
                try:
                    vehicle_ht = vehicle_height_ft or 13.5
                    bridge_alerts, bridge_check_ok = await asyncio.wait_for(
                        _get_bridge_clearances(route_geometry, vehicle_ht), timeout=BRIDGE_CHECK_TRUST_SECONDS
                    )
                    # bridge_check_ok is the service's own ground-truth status — an internally
                    # swallowed Overpass failure/timeout reports False here and must NEVER be
                    # treated as a confirmed "checked, zero restrictions found" result.
                    vehicle_restriction_checked = bridge_check_ok
                    if bridge_check_ok:
                        vehicle_restriction_blocked = any((a.get("margin_ft", 1.0) < 0) for a in (bridge_alerts or []))
                except Exception as exc:  # noqa: BLE001
                    logger.warning("alt_route_bridge_check_failed route_index=%s: %s", route_index, exc)

        uncertain = data_incomplete or coverage_gap_too_wide or (bridge_alerts_enabled and not vehicle_restriction_checked)
        uncertainty_reason = None
        if data_incomplete:
            uncertainty_reason = "Some weather/alert data was unavailable for this route."
        elif coverage_gap_too_wide:
            uncertainty_reason = f"Weather coverage gap of {gap_miles:.0f} miles could hide an undetected hazard."
        elif bridge_alerts_enabled and not vehicle_restriction_checked:
            uncertainty_reason = "Vehicle height/clearance could not be verified for this route."

        hazard_exposures = [
            HazardExposure(
                alert_id=h.alert_id, event=h.event, severity=h.severity,
                exposure_miles=h.exposure_miles, exposure_minutes=h.exposure_minutes,
                exposure_method=h.exposure_method, entry_mile=h.entry_mile,
                temporally_relevant=h.temporally_relevant, weight=h.weight,
                # Reuses the same alert geometry already fetched above for scoring — no
                # extra NWS requests. Validated/filtered by _sanitize_hazard_geometry, which
                # also enforces that only confirmed polygon_intersection hazards ever carry
                # geometry (never a zone-only/uncertain one).
                geometry=_sanitize_hazard_geometry(
                    seen_alerts[h.alert_id].geometry if h.alert_id in seen_alerts else None,
                    h.exposure_method,
                ),
            )
            for h in hazard_results
        ]

        return RouteWeatherRisk(
            route_index=route_index,
            distance_miles=distance_miles,
            duration_minutes=duration_minutes,
            risk_score=risk_score,
            risk_level=risk_level,
            hazard_count=hazard_count,
            severe_weather=severe,
            worst_road_condition=worst_condition,
            vehicle_restriction_checked=vehicle_restriction_checked,
            vehicle_restriction_blocked=vehicle_restriction_blocked,
            uncertain=uncertain,
            uncertainty_reason=uncertainty_reason,
            eta_adjusted=eta_adjusted,
            forecast_horizon_limited=forecast_horizon_limited,
            summary=route_summary,
            hazard_exposures=hazard_exposures,
            raw_risk_penalty=raw_risk_penalty,
            coverage_gap_miles=round(gap_miles, 1),
        )

    try:
        return await asyncio.wait_for(_run(), timeout=ALT_ROUTE_EVAL_TIMEOUT_SECONDS + 2.0)
    except asyncio.TimeoutError:
        return RouteWeatherRisk(
            route_index=route_index,
            distance_miles=distance_miles,
            duration_minutes=duration_minutes,
            risk_score=0,
            risk_level="unknown",
            vehicle_restriction_checked=not bridge_alerts_enabled,
            uncertain=True,
            uncertainty_reason="Weather evaluation for this route timed out.",
            summary="Weather risk assessment timed out for this route.",
            raw_risk_penalty=100.0,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("alt_route_eval_unexpected_error route_index=%s: %s", route_index, exc)
        return RouteWeatherRisk(
            route_index=route_index,
            distance_miles=distance_miles,
            duration_minutes=duration_minutes,
            risk_score=0,
            risk_level="unknown",
            vehicle_restriction_checked=not bridge_alerts_enabled,
            uncertain=True,
            uncertainty_reason="Weather evaluation failed for this route.",
            summary="Unable to evaluate this alternate route.",
            raw_risk_penalty=100.0,
        )


# Smart Weather Rerouting Phase 3: conservative thresholds for the saturated-score fallback.
# When both the primary and a candidate route's bounded risk_score have hit the 0 floor, the
# scale itself can no longer distinguish them — these thresholds (on the UNCLAMPED, severity-
# weighted exposure delta) decide whether a real underlying difference is big enough to still
# recommend the candidate. Deliberately conservative: both an absolute AND a relative bar must
# be cleared, consistent with never lowering the recommendation bar just because the normal
# score-based comparison ran out of room.
SATURATED_COMPARISON_MIN_DELTA_ABS = _env_float("SATURATED_COMPARISON_MIN_DELTA_ABS", 10.0)
SATURATED_COMPARISON_MIN_DELTA_RATIO = _env_float("SATURATED_COMPARISON_MIN_DELTA_RATIO", 0.3)


def _route_total_weighted_exposure(route: RouteWeatherRisk) -> float:
    return sum(
        h.weight * h.exposure_miles for h in route.hazard_exposures
        if h.exposure_method == "polygon_intersection" and h.temporally_relevant
    )


def _build_recommendation_message(primary: RouteWeatherRisk, best: RouteWeatherRisk, saturated: bool) -> str:
    best_ids = {h.alert_id for h in best.hazard_exposures if h.exposure_method == "polygon_intersection"}
    avoided_events = sorted({
        h.event for h in primary.hazard_exposures
        if h.exposure_method == "polygon_intersection" and h.temporally_relevant and h.alert_id not in best_ids
    })
    shared_events = sorted({
        h.event for h in best.hazard_exposures
        if h.exposure_method == "polygon_intersection" and h.temporally_relevant and h.shared_with_all_routes
    })

    if saturated:
        message = f"Both routes show extreme weather risk, but Route {best.route_index} has meaningfully less severe-weather exposure."
    else:
        # Wording: "weather-exposure points", not "safety points" — this score measures
        # calculated weather exposure, not an overall road-safety guarantee.
        message = (
            f"Alternate route {best.route_index} has lower calculated weather exposure "
            f"(+{best.risk_score - primary.risk_score} weather-exposure points)."
        )
    if avoided_events:
        message += f" Avoids: {', '.join(avoided_events)}."
    if shared_events:
        message += f" Still crosses (unavoidable on any evaluated route): {', '.join(shared_events)}."
    return message


def select_weather_reroute(routes: List[RouteWeatherRisk]) -> WeatherRerouteAssessment:
    """Pure comparison/selection over already-evaluated routes (routes[0] must be the primary route).
    Never recommends a route whose hazard or vehicle-restriction data is incomplete, and only
    recommends rerouting when a candidate meaningfully reduces weather risk. Returns one of three
    explicit outcomes (comparison_outcome) rather than conflating "evaluated fine, no better route"
    with "couldn't reliably compare at all"."""
    if not routes:
        return WeatherRerouteAssessment()

    primary_risk = routes[0]
    any_uncertain = any(r.uncertain for r in routes)

    if primary_risk.uncertain:
        # Can't even trust the baseline — no comparison against it can be reliable.
        return WeatherRerouteAssessment(
            routes=routes,
            recommended_route_index=None,
            reroute_recommended=False,
            message="Insufficient weather data to reliably compare routes.",
            uncertain=True,
            comparison_outcome="insufficient_evidence",
        )

    alternates = routes[1:]
    candidates = [
        r for r in alternates
        if not r.uncertain
        and r.vehicle_restriction_checked
        and not r.vehicle_restriction_blocked
    ]

    best: Optional[RouteWeatherRisk] = None
    best_rank = -1.0
    best_saturated = False
    for cand in candidates:
        improvement = cand.risk_score - primary_risk.risk_score
        saturated = primary_risk.risk_score == 0 and cand.risk_score == 0
        if saturated:
            # The bounded 0-100 scale can no longer distinguish these two routes — compare
            # the underlying, unclamped severity-weighted exposure directly so a meaningful
            # difference (e.g. a 100mi vs a 20mi severe-weather crossing) is not lost.
            delta = weather_exposure.exposure_delta_vs_primary(primary_risk.hazard_exposures, cand.hazard_exposures)
            if delta < SATURATED_COMPARISON_MIN_DELTA_ABS:
                continue
            primary_total = _route_total_weighted_exposure(primary_risk)
            if primary_total > 0 and (delta / primary_total) < SATURATED_COMPARISON_MIN_DELTA_RATIO:
                continue
            rank = delta
        else:
            if improvement < ALT_ROUTE_MIN_RISK_IMPROVEMENT:
                continue
            rank = float(improvement)

        if best is None or rank > best_rank:
            best = cand
            best_rank = rank
            best_saturated = saturated

    if best is not None:
        return WeatherRerouteAssessment(
            routes=routes,
            recommended_route_index=best.route_index,
            reroute_recommended=True,
            message=_build_recommendation_message(primary_risk, best, best_saturated),
            uncertain=any_uncertain,
            comparison_outcome="lower_risk_found",
        )

    # No usable candidate improved on the primary. Distinguish "we confidently checked and
    # none were better/viable" from "we couldn't reliably tell" (only the latter is
    # insufficient_evidence) — a route disqualified for a CONFIRMED reason (e.g. a real
    # bridge-clearance conflict) is not the same as one we simply couldn't evaluate.
    has_uncertain_alternate = any(r.uncertain for r in alternates)
    if alternates and not candidates and has_uncertain_alternate:
        return WeatherRerouteAssessment(
            routes=routes,
            recommended_route_index=None,
            reroute_recommended=False,
            message="Insufficient weather data to reliably compare alternate routes.",
            uncertain=True,
            comparison_outcome="insufficient_evidence",
        )

    return WeatherRerouteAssessment(
        routes=routes,
        recommended_route_index=None,
        reroute_recommended=False,
        message=(
            "No lower-risk route identified among successfully evaluated routes. "
            "Some alternatives could not be assessed."
            if has_uncertain_alternate
            else "No safer alternate route found."
        ),
        uncertain=any_uncertain,
        comparison_outcome="no_lower_risk_found",
    )


def parse_lat_lng(value: Optional[str]) -> Optional[Dict[str, float]]:
    """Parse a coordinate pair from flexible input (lat,lng or space-separated)."""
    if not value:
        return None

    # Try comma split first, otherwise whitespace split
    if "," in value:
        parts = [p.strip() for p in value.split(",") if p.strip()]
    else:
        parts = [p.strip() for p in value.split() if p.strip()]

    # Fallback: extract first two numbers anywhere in the string
    if len(parts) != 2:
        nums = re.findall(r"[-+]?\d*\.?\d+", value)
        if len(nums) < 2:
            return None
        parts = nums[:2]

    try:
        lat_val = float(parts[0])
        lon_val = float(parts[1])
    except Exception:
        return None

    if not (-90 <= lat_val <= 90 and -180 <= lon_val <= 180):
        return None

    # Provide both lng and lon for downstream providers (fake fixtures expect lon)
    return {"lat": lat_val, "lng": lon_val, "lon": lon_val}


POLYLINE_PRECISION = 5 if ROUTECAST_MODE in {"demo", "test"} else 6


def decode_route_polyline(encoded_polyline: Optional[str]) -> List[tuple[float, float]]:
    """Decode route polylines with env-aware precision and fallback."""
    if not encoded_polyline:
        return []

    primary = POLYLINE_PRECISION
    fallback = 6 if primary == 5 else 5
    for precision in (primary, fallback):
        try:
            coords = polyline.decode(encoded_polyline, precision)
            if len(coords) >= 2:
                return coords
        except Exception:
            continue
    return []

async def generate_ai_summary(waypoints_weather: List[WaypointWeather], origin: str, destination: str, packing: List[PackingSuggestion]) -> Optional[str]:
    """Generate AI-powered weather summary using Gemini Flash."""

    weather_info: List[str] = []
    all_alerts: List[str] = []

    for wp in waypoints_weather:
        if wp.weather:
            info = f"- {wp.waypoint.name} ({wp.waypoint.distance_from_start} mi): "
            info += f"{wp.weather.temperature}°{wp.weather.temperature_unit}, "
            info += f"{wp.weather.conditions}, Wind: {wp.weather.wind_speed} {wp.weather.wind_direction}"
            if wp.waypoint.arrival_time:
                info += f" (ETA: {wp.waypoint.arrival_time[:16]})"
            weather_info.append(info)

        for alert in wp.alerts:
            all_alerts.append(f"- {alert.event}: {alert.headline}")

    weather_text = "\n".join(weather_info) if weather_info else "No weather data available"
    alerts_text = "\n".join(set(all_alerts)) if all_alerts else "No active alerts"
    packing_text = ", ".join([p.item for p in packing[:5]]) if packing else "Standard travel items"

    prompt = f"""You are a helpful travel weather assistant. Provide a brief, driver-friendly weather summary for a road trip.

Route: {origin} to {destination}

Weather along route:
{weather_text}

Active Alerts:
{alerts_text}

Suggested packing: {packing_text}

Provide a 2-3 sentence summary focusing on:
1. Overall driving conditions
2. Any weather concerns or hazards
3. Key recommendations for the driver

Be concise and practical."""
    client, model_name = get_gemini_model()
    loop = asyncio.get_event_loop()
    response_obj = await loop.run_in_executor(
        None,
        lambda: client.models.generate_content(model=model_name, contents=prompt),
    )
    return getattr(response_obj, "text", None) or None

# ==================== API Routes ====================


class ContactRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    email: EmailStr
    message: str = Field(..., min_length=10, max_length=3000)
    company: Optional[str] = Field(default="")


class TestEmailRequest(BaseModel):
    to: str
    subject: str = "Routecast test"
    text: str = "Hello from Routecast"


@api_router.post("/contact")
async def contact(payload: ContactRequest, request: Request):
    # Honeypot: ignore submissions that fill the hidden field
    if payload.company:
        return {"ok": True}

    client_ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else "unknown")
    user_agent = request.headers.get("user-agent", "unknown")

    _check_contact_rate_limit(client_ip)

    try:
        sent = send_contact_email(payload.name, payload.email, payload.message, client_ip, user_agent)
    except EmailDeliveryError as exc:
        raise HTTPException(status_code=502, detail=str(exc))

    return {"ok": sent}


@api_router.post("/email/test")
async def send_test_email_endpoint(payload: TestEmailRequest, x_admin_token: Optional[str] = Header(None)):
    if not ADMIN_TOKEN or x_admin_token != ADMIN_TOKEN:
        raise HTTPException(status_code=403, detail="Forbidden")

    try:
        sent = send_test_email(payload.to, payload.subject, payload.text)
    except EmailDeliveryError as exc:
        raise HTTPException(status_code=502, detail=str(exc))

    return {"sent": sent}

@api_router.get("/")
async def root():
    # Redirect root requests to the public landing page
    return RedirectResponse(url="/landing", status_code=status.HTTP_307_TEMPORARY_REDIRECT)


@api_router.get("/nws/alerts")
async def nws_point_alerts(lat: float = Query(...), lon: float = Query(...)):
    """Debug endpoint to fetch raw NWS alerts for a single point."""
    started = time.perf_counter()
    url = f"https://api.weather.gov/alerts/active?point={lat:.4f},{lon:.4f}"
    headers = {
        "User-Agent": "RoutecastWeather (support@routecastweather.com)",
        "Accept": "application/geo+json",
    }
    status_code: Optional[int] = None
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(url, headers=headers)
        status_code = resp.status_code
        data: Dict[str, Any] = {}
        features: List[Dict[str, Any]] = []

        if status_code == 200:
            data = resp.json()
            features = data.get("features", []) or []
        else:
            try:
                data = resp.json()
            except Exception:
                data = {}

        sample_events = [
            (feature.get("properties", {}) or {}).get("event")
            for feature in features[:3]
        ]

        logger.info(
            "nws_point_debug",
            extra={
                "lat": round(lat, 4),
                "lon": round(lon, 4),
                "status": status_code,
                "features": len(features),
                "first_events": sample_events,
                "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 2),
            },
        )

        alerts = []
        for feature in features:
            props = feature.get("properties", {}) or {}
            alerts.append(
                {
                    "id": props.get("id") or feature.get("id"),
                    "event": props.get("event"),
                    "headline": props.get("headline") or props.get("event"),
                    "severity": props.get("severity"),
                    "certainty": props.get("certainty"),
                    "urgency": props.get("urgency"),
                    "area": props.get("areaDesc"),
                    "onset": props.get("onset"),
                    "effective": props.get("effective"),
                    "expires": props.get("expires"),
                    "ends": props.get("ends"),
                    "instruction": props.get("instruction"),
                    "source": props.get("senderName"),
                }
            )

        return {
            "count": len(features),
            "sample_events": sample_events,
            "alerts": alerts,
            "status": status_code,
        }
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "nws_point_debug_error",
            extra={
                "lat": round(lat, 4),
                "lon": round(lon, 4),
                "status": status_code,
                "error": str(exc),
            },
        )
        raise HTTPException(status_code=500, detail="Failed to fetch NWS alerts")

@api_router.get("/health")
async def health_check():
    sha = BUILD_SHA
    branch = os.getenv("RENDER_GIT_BRANCH", "unknown")
    service = os.getenv("RENDER_SERVICE_NAME", "unknown")
    return {
        "ok": True,
        "time": datetime.utcnow().isoformat(),
        "sha": sha,
        "build_time": BUILD_TIME,
        "branch": branch,
        "service": service,
    }

@api_router.post("/route/weather", response_model=RouteWeatherResponse)
async def get_route_weather(request: RouteRequest):
    """Get weather along a route from origin to destination."""
    t0 = time.perf_counter()
    timings: Dict[str, float] = {}

    def mark(name: str):
        timings[name] = round((time.perf_counter() - t0) * 1000.0, 2)

    logger.info("Route weather request received", extra={
        "origin": request.origin,
        "destination": request.destination,
        "stops": len(request.stops or []),
        "vehicle_type": request.vehicle_type,
        "mode": request.mode,
        "trucker_mode": request.trucker_mode,
    })

    payload_flags = {
        "has_waypoints": request.waypoints is not None,
        "has_route_waypoints": bool(getattr(request, "route_waypoints", None)),
        "has_stops": bool(request.stops),
        "has_push_token": bool(request.push_token),
    }
    logger.info("route_weather_payload_keys", extra=payload_flags)

    try:
        raw_request = request.model_dump(mode="json", exclude_none=False)
        logger.info("route_weather_request_raw", extra={
            "keys": list(raw_request.keys()),
            "has_push_token": bool(raw_request.get("push_token")),
            "push_token_prefix": str(raw_request.get("push_token", ""))[:12],
        })
    except Exception as exc:
        logger.warning("route_weather_request_raw_dump_failed", extra={"error": str(exc)})

    missing_flags = {
        "origin_present": bool(request.origin),
        "destination_present": bool(request.destination),
        "waypoints_count": len(request.waypoints or []),
    }
    logger.info("route_weather_required_fields", extra=missing_flags)

    route_id = str(uuid.uuid4())

    # Normalize vehicle and routing options
    vehicle_type = request.vehicle_type or "car"
    routing_options = {
        "avoid_highways": request.avoid_highways,
        "avoid_tolls": request.avoid_tolls,
        "prefer_campgrounds": request.prefer_campgrounds,
        "mode": request.mode,
        # Smart Weather Rerouting Phase 0: always attempt exclude=motorway/exclude=toll corridor
        # generation in addition to Mapbox's own alternatives=true routes (Phase 1's risk
        # comparison runs over whatever route_alternatives this produces, unchanged either way).
        "generate_corridors": True,
    }
    # Drop unset options so downstream helpers can use clean dicts
    routing_options = {k: v for k, v in routing_options.items() if v is not None}
    
    # Parse departure time
    departure_time = None
    if request.departure_time:
        try:
            departure_time = datetime.fromisoformat(request.departure_time.replace('Z', '+00:00'))
        except:
            departure_time = datetime.now()
    else:
        departure_time = datetime.now()
    
    # Resolve origin and destination (support direct lat,lng) with caching
    origin_coords = parse_lat_lng(request.origin)
    dest_coords = parse_lat_lng(request.destination)

    async def resolve_origin():
        if origin_coords:
            logger.info("Using direct coordinates for origin")
            return origin_coords
        return await cached_geocode(request.origin)

    async def resolve_dest():
        if dest_coords:
            logger.info("Using direct coordinates for destination")
            return dest_coords
        return await cached_geocode(request.destination)

    origin_coords, dest_coords = await asyncio.gather(resolve_origin(), resolve_dest())
    mark("geocode")

    if not origin_coords:
        raise HTTPException(status_code=400, detail=f"Could not geocode origin: {request.origin}")
    if not dest_coords:
        raise HTTPException(status_code=400, detail=f"Could not geocode destination: {request.destination}")
    
    # Geocode stops if any
    stop_coords = []
    if request.stops:
        for stop in request.stops:
            coords = parse_lat_lng(stop.location) or await geocode_location(stop.location)
            if coords:
                stop_coords.append(coords)

    # Incorporate optional raw waypoints/route_waypoints into stop list if provided
    raw_waypoints = list(request.waypoints or [])
    route_waypoints = getattr(request, "route_waypoints", None) or []
    for wp in route_waypoints:
        try:
            lat = getattr(wp, "latitude", None) or getattr(wp, "lat", None)
            lon = getattr(wp, "longitude", None) or getattr(wp, "lon", None)
            if lat is not None and lon is not None:
                raw_waypoints.append({"lat": float(lat), "lng": float(lon)})
        except Exception:
            continue
    for wp in raw_waypoints:
        if not isinstance(wp, dict):
            continue
        lat = wp.get("lat") or wp.get("latitude")
        lon = wp.get("lng") or wp.get("lon") or wp.get("longitude")
        if lat is None or lon is None:
            continue
        try:
            stop_coords.append({"lat": float(lat), "lng": float(lon)})
        except Exception:
            continue
    
    # Trucks and RVs get a route planned around their height. Everyone else, and any HERE failure, uses Mapbox.
    bridge_alerts_enabled = bool(request.bridge_height_alerts_enabled) or bool(request.trucker_mode)
    wants_here = (bool(request.trucker_mode) or (bridge_alerts_enabled and bool(request.vehicle_height_ft))) and here_routing.enabled()
    route_data = await tall_vehicle_route(request, origin_coords, dest_coords, stop_coords) if wants_here else None
    here_route = route_data
    if not route_data:
        route_data = await cached_route(origin_coords, dest_coords, stop_coords if stop_coords else None, routing_options or None)
    mark("route_fetch")
    if not route_data:
        detail = f"No drivable route found between {request.origin} and {request.destination}."
        logger.warning("route_weather_no_route", extra={"detail": detail, "route_id": route_id})
        raise HTTPException(status_code=400, detail=detail)
    
    route_geometry = route_data.get('geometry')
    if not route_geometry:
        # Fall back to straight-line polyline between origin/destination
        try:
            o_lat = origin_coords.get("lat")
            o_lon = origin_coords.get("lng") or origin_coords.get("lon") or origin_coords.get("longitude")
            d_lat = dest_coords.get("lat")
            d_lon = dest_coords.get("lng") or dest_coords.get("lon") or dest_coords.get("longitude")
            route_geometry = polyline.encode([(o_lat, o_lon), (d_lat, d_lon)], precision=6)
            logger.warning("route_weather_missing_geometry_fallback", extra={"route_id": route_id})
        except Exception:
            logger.warning("route_weather_missing_geometry_no_fallback", extra={"route_id": route_id})
            route_geometry = ""

    geometry_index = build_geometry_mile_index(route_geometry)

    raw_distance = route_data.get('distance') or 0.0
    # Demo/test fixtures store miles; prod stores meters
    if ROUTECAST_MODE in {"demo", "test"} and raw_distance:
        total_distance_meters = raw_distance * 1609.344
    else:
        total_distance_meters = raw_distance
    if not total_distance_meters:
        try:
            o_lat = origin_coords.get("lat")
            o_lon = origin_coords.get("lng") or origin_coords.get("lon") or origin_coords.get("longitude")
            d_lat = dest_coords.get("lat")
            d_lon = dest_coords.get("lng") or dest_coords.get("lon") or dest_coords.get("longitude")
            total_distance_meters = haversine_distance(o_lat, o_lon, d_lat, d_lon) * 1609.344
        except Exception:
            total_distance_meters = 0.0

    total_duration_seconds = int(route_data.get('duration', 0) or 0)
    if ROUTECAST_MODE in {"demo", "test"} and total_duration_seconds > 0:
        total_duration_seconds *= 60
    if total_duration_seconds <= 0 and total_distance_meters > 0:
        total_duration_seconds = int(calculate_eta(total_distance_meters / 1609.344) * 60)
    total_duration_minutes = int(round(total_duration_seconds / 60)) if total_duration_seconds > 0 else int(round(calculate_eta(total_distance_meters / 1609.344)))

    # Build waypoints: prefer provided waypoints, else resample geometry, else synthesize start/end
    dep_time = departure_time or datetime.now()

    def synthesize_start_end() -> List[Waypoint]:
        def _co(coord, key):
            return coord.get(key) or coord.get(key[:3])
        o_lat = _co(origin_coords, "lat")
        o_lon = origin_coords.get("lng") or origin_coords.get("lon") or origin_coords.get("longitude")
        d_lat = _co(dest_coords, "lat")
        d_lon = dest_coords.get("lng") or dest_coords.get("lon") or dest_coords.get("longitude")
        distance = haversine_distance(o_lat, o_lon, d_lat, d_lon) if None not in (o_lat, o_lon, d_lat, d_lon) else 0.0
        eta_mins = calculate_eta(distance)
        arrival = dep_time + timedelta(minutes=eta_mins)
        return [
            Waypoint(lat=o_lat or 0.0, lon=o_lon or 0.0, name="Start", distance_from_start=0.0, eta_minutes=0, arrival_time=dep_time.isoformat()),
            Waypoint(lat=d_lat or 0.0, lon=d_lon or 0.0, name="Destination", distance_from_start=round(distance, 1), eta_minutes=eta_mins, arrival_time=arrival.isoformat()),
        ]

    if raw_waypoints:
        waypoints = []
        coords_chain = []
        o_lat = origin_coords.get("lat")
        o_lon = origin_coords.get("lng") or origin_coords.get("lon") or origin_coords.get("longitude")
        d_lat = dest_coords.get("lat")
        d_lon = dest_coords.get("lng") or dest_coords.get("lon") or dest_coords.get("longitude")
        coords_chain.append((o_lat, o_lon, "Start"))
        for idx, wp in enumerate(raw_waypoints, start=1):
            try:
                lat = wp.get("lat") or wp.get("latitude")
                lon = wp.get("lng") or wp.get("lon") or wp.get("longitude")
                if lat is None or lon is None:
                    continue
                coords_chain.append((float(lat), float(lon), wp.get("name") or f"Point {idx}"))
            except Exception:
                continue
        coords_chain.append((d_lat, d_lon, "Destination"))

        cumulative = 0.0
        last_lat, last_lon, last_name = coords_chain[0]
        waypoints.append(Waypoint(lat=last_lat or 0.0, lon=last_lon or 0.0, name=last_name, distance_from_start=0.0, eta_minutes=0, arrival_time=dep_time.isoformat()))
        for lat, lon, name in coords_chain[1:]:
            seg = haversine_distance(last_lat, last_lon, lat, lon) if None not in (last_lat, last_lon, lat, lon) else 0.0
            cumulative += seg
            eta_mins = calculate_eta(cumulative)
            arrival = dep_time + timedelta(minutes=eta_mins)
            waypoints.append(Waypoint(lat=lat or 0.0, lon=lon or 0.0, name=name, distance_from_start=round(cumulative, 1), eta_minutes=eta_mins, arrival_time=arrival.isoformat()))
            last_lat, last_lon = lat, lon
    else:
        if ROUTECAST_MODE in {"demo", "test"}:
            waypoints = synthesize_start_end()
        else:
            waypoints = extract_waypoints_from_route(route_geometry, interval_miles=RESAMPLE_MILES, departure_time=departure_time)
            if not waypoints:
                logger.warning("Route waypoints empty, falling back to origin/destination only", extra={"route_id": route_id})
                waypoints = synthesize_start_end()
    
    # Get weather for each waypoint (with concurrent requests)
    waypoints_weather = []
    has_severe = False
    
    async def fetch_waypoint_weather(wp: Waypoint, index: int, total: int, origin_name: str, dest_name: str) -> WaypointWeather:
        nonlocal has_severe
        weather = await get_noaa_weather(wp.lat, wp.lon)
        alerts, alerts_status = await get_noaa_alerts(wp.lat, wp.lon)
        
        # Get location name via reverse geocoding
        location_name = await reverse_geocode(wp.lat, wp.lon)
        
        # Build display name with point number and location
        if index == 0:
            display_name = f"Start - {origin_name}"
        elif index == total - 1:
            display_name = f"End - {dest_name}"
        else:
            point_label = f"Point {index}"
            if location_name:
                display_name = f"{point_label} - {location_name}"
            else:
                display_name = point_label
        
        # Update waypoint with location name
        updated_wp = Waypoint(
            lat=wp.lat,
            lon=wp.lon,
            name=display_name,
            distance_from_start=wp.distance_from_start,
            eta_minutes=wp.eta_minutes,
            arrival_time=wp.arrival_time
        )
        
        # Check for severe weather
        severe_severities = ['Extreme', 'Severe']
        if any(a.severity in severe_severities for a in alerts):
            has_severe = True
        
        return WaypointWeather(
            waypoint=updated_wp,
            weather=weather,
            alerts=alerts,
            alerts_status=alerts_status,
        )
    
    # Fetch weather concurrently (alerts deferred to follow-up)
    total_waypoints = len(waypoints)

    async def fetch_weather_only(wp: Waypoint, index: int, total: int, origin_name: str, dest_name: str) -> WaypointWeather:
        weather = await get_noaa_weather(wp.lat, wp.lon)
        location_name = await reverse_geocode(wp.lat, wp.lon)
        if index == 0:
            display_name = f"Start - {origin_name}"
        elif index == total - 1:
            display_name = f"End - {dest_name}"
        else:
            display_name = location_name or wp.name

        updated_wp = Waypoint(
            lat=wp.lat,
            lon=wp.lon,
            name=display_name,
            distance_from_start=wp.distance_from_start,
            eta_minutes=wp.eta_minutes,
            arrival_time=wp.arrival_time,
        )

        return WaypointWeather(
            waypoint=updated_wp,
            weather=weather,
            alerts=[],
            alerts_status="unavailable",
        )

    tasks = [fetch_waypoint_weather(wp, i, total_waypoints, request.origin, request.destination) for i, wp in enumerate(waypoints)]
    waypoints_weather = await asyncio.gather(*tasks)
    mark("weather_fetch")

    if ROUTECAST_MODE in {"demo", "test"}:
        hazard_waypoints = list(waypoints)
    else:
        hazard_waypoints = extract_waypoints_from_route(route_geometry, interval_miles=50.0, departure_time=departure_time)
        if not hazard_waypoints:
            hazard_waypoints = list(waypoints)

    # Persist active route monitor for alerts if push token provided and DB available
    if request.push_token:
        logger.info(
            "route_weather_monitor_start_attempt",
            extra={
                "route_id": route_id,
                "has_token": True,
                "push_token_prefix": request.push_token[:12] if isinstance(request.push_token, str) else None,
            },
        )
        try:
            route_points = [
                {
                    "lat": wp.lat,
                    "lon": wp.lon,
                    "name": wp.name,
                    "distance_from_start": wp.distance_from_start,
                    "eta_minutes": wp.eta_minutes,
                    "arrival_time": wp.arrival_time,
                }
                for wp in waypoints
                if wp.lat is not None and wp.lon is not None
            ]

            if not route_points:
                logger.warning("[route-weather] route monitor skipped: missing route points for token=%s", request.push_token[:16])
            else:
                sample_miles = float(os.environ.get("ROUTE_ALERTS_SAMPLING_MILES", 10.0))
                max_points = int(os.environ.get("ROUTE_ALERTS_MAX_POINTS", 25))
                sample_points = sample_route_points(route_points, sample_miles=sample_miles, max_points=max_points)
                bbox = _compute_bbox(route_points)

                # Use shared alert service to ensure only one active monitor per user/token
                service = get_route_alert_service()
                service.start_monitor(
                    user_id=request.push_token,
                    push_token=request.push_token,
                    route_id=route_id,
                    route_points=route_points,
                    sample_points=sample_points,
                    route_polyline=route_geometry,
                    bbox=bbox,
                    sample_miles=sample_miles,
                    max_points=max_points,
                )
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.warning("[route-weather] failed to persist route monitor: %s", exc)
    
    # Generate packing suggestions
    packing_suggestions = generate_packing_suggestions(list(waypoints_weather))
    
    # Build weather timeline
    weather_timeline = build_weather_timeline(list(waypoints_weather))
    
    # Generate AI summary when Gemini is available/configured; degrade gracefully otherwise
    ai_summary = None
    if CHAT_AVAILABLE and os.getenv("GEMINI_API_KEY"):
        try:
            ai_summary = await generate_ai_summary(list(waypoints_weather), request.origin, request.destination, packing_suggestions)
        except Exception as e:
            logger.warning("AI summary skipped: %s", e)
    else:
        logger.info("AI summary disabled; Gemini not configured")
    
    # NEW: Calculate safety score based on vehicle type
    safety_score = calculate_safety_score(list(waypoints_weather), vehicle_type)

    # NEW: Get turn-by-turn directions with road conditions (used for hazard enrichment)
    # The written directions must follow the same route as the map, so a HERE route brings its own.
    turn_by_turn = await get_turn_by_turn_directions(origin_coords, dest_coords, list(waypoints_weather), **({"route": here_route} if here_route else {}))
    turn_by_turn = turn_by_turn or []

    total_distance = compute_total_distance_miles(route_data, turn_by_turn, list(waypoints_weather))

    if not turn_by_turn:
        logger.info(
            "turn_by_turn empty; using route distance fallback total_distance_miles=%s",
            total_distance,
            extra={"route_id": route_id},
        )

    # Hazard alerts deferred to follow-up endpoint to avoid blocking
    hazard_alerts: List[HazardAlert] = []
    road_conditions: List[ConditionSegment] = []
    weather_conditions: List[ConditionSegment] = []

    # Cache context for single follow-up hazard fetch
    cache_route_context(route_id, {
        "hazard_waypoints": [wp.model_dump() for wp in hazard_waypoints],
        "departure_time": departure_time.isoformat(),
        "total_distance_miles": total_distance,
        "total_duration_minutes": total_duration_minutes,
        "route_geometry": route_geometry,
        "origin": request.origin,
        "destination": request.destination,
    })
    mark("context_cached")

    # NEW: Find rest stops along the route
    rest_stops = await find_rest_stops(route_geometry, list(waypoints_weather))
    
    # NEW: Calculate optimal departure window
    optimal_departure = calculate_optimal_departure(request.origin, request.destination, list(waypoints_weather), departure_time)
    
    # NEW: Generate trucker-specific warnings
    # Bridge alerts are ALWAYS available (safety feature), trucker mode adds wind/weather warnings
    trucker_warnings = []
    if request.trucker_mode or request.vehicle_height_ft:
        trucker_warnings = generate_trucker_warnings(list(waypoints_weather), request.vehicle_height_ft)

    # Bridge clearance. A HERE route was already planned around the height, and names any limit it could not avoid.
    # Otherwise OpenStreetMap is asked. Default is off; only checked when the client asks for it.
    bridge_clearance_alerts: List[Dict[str, Any]] = []
    bridge_check_succeeded = False
    if here_route:
        bridge_clearance_alerts, bridge_check_succeeded = list(here_route["restrictions"]), True
        trucker_warnings.insert(0, "Google Maps and Apple Maps do not plan around vehicle height and may choose a different road. Follow RouteCast's directions and posted clearance signs.")
        for limit in here_route["other_restrictions"]:
            trucker_warnings.insert(0, f"This route breaks a road restriction for your vehicle: {limit}. Do not follow it without checking.")
    elif route_geometry and bridge_alerts_enabled:
        vehicle_ht = (request.vehicle_height_ft or 13.5)
        try:
            # get_bridge_clearances_for_route_with_status reports real success/failure — a
            # swallowed Overpass outage/timeout/decode error returns succeeded=False and must
            # never be reused downstream as a confirmed "checked, nothing found" result.
            bridge_clearance_alerts, bridge_check_succeeded = await _get_bridge_clearances(route_geometry, vehicle_ht)
        except Exception as _bridge_err:
            logger.exception("[bridge_height] lookup failed: %s", _bridge_err)
        if wants_here:
            # This is an ordinary car route. OpenStreetMap finding nothing on it does not verify it for a tall vehicle.
            bridge_check_succeeded = False
            trucker_warnings.insert(0, "Bridge clearance not verified. Truck and RV routing is unavailable, so this route was not planned around your vehicle's height.")

    # NEW: Analyze road conditions. The severity-only reroute signal returned here
    # (now underscore-prefixed) cannot confirm a safer alternative actually exists, so it
    # is intentionally NOT used to set the externally-visible reroute_recommended/reason
    # below — hazard severity itself remains fully visible via road_condition_summary /
    # worst_road_condition regardless. reroute_recommended only becomes true once a bridge
    # physical conflict is found (below) or Smart Weather Rerouting confirms a genuinely
    # lower-risk alternate (after it runs, further down).
    road_condition_summary, worst_road_condition, _legacy_severity_reroute_needed, _legacy_severity_reason, coverage_gaps_segments, coverage_gap_miles = analyze_route_conditions(list(waypoints_weather))
    reroute_recommended = False
    reroute_reason: Optional[str] = None

    # If a bridge physically blocks the vehicle, upgrade reroute flags regardless of
    # weather — this is a hard physical constraint (any alternative is better than a
    # too-low bridge), not a weather-risk comparison, so it does not need verification
    # from Smart Weather Rerouting below.
    bridge_conflicts = [a for a in bridge_clearance_alerts if a.get("margin_ft", 1.0) < 0]
    clearance_status = (
        "not_checked" if not bridge_alerts_enabled else "restriction_detected" if any(a.get("warning_level") == "danger" for a in bridge_clearance_alerts)
        else "no_known_restriction" if bridge_check_succeeded and not (here_route or {}).get("other_restrictions") else "unverified"
    )
    if bridge_conflicts:
        reroute_recommended = True
        reroute_reason = f"Bridge clearance conflict at {bridge_conflicts[0]['bridge_name']}"

    # Smart Weather Rerouting Phase 0: surface up to 3 distinct alternate route geometries
    # (empty when the provider found none that were both genuinely different and reasonably sized).
    route_alternatives: List[RouteGeometryOption] = []
    for alt_idx, alt in enumerate((route_data.get("alternatives") or [])[:ALT_ROUTE_MAX_ALTERNATES], start=1):
        alt_geometry = alt.get("geometry") or ""
        if not alt_geometry:
            continue
        alt_distance_miles, alt_duration_minutes = _alt_route_distance_duration(alt)
        route_alternatives.append(RouteGeometryOption(
            index=alt_idx,
            route_geometry=alt_geometry,
            distance_miles=alt_distance_miles,
            duration_minutes=alt_duration_minutes,
            generation_method=alt.get("generation_method", "mapbox_alternative"),
        ))

    # Smart Weather Rerouting Phase 1/3: evaluate the primary route + every alternate concurrently,
    # using the identical methodology for all of them, so the comparison is apples-to-apples and
    # adding alternates doesn't add wall-clock time (bounded by the slowest single evaluation).
    weather_reroute: Optional[WeatherRerouteAssessment] = None
    if SMART_REROUTE_ENABLED:
        try:
            eval_specs = [(0, route_geometry, round(total_distance, 1), total_duration_minutes)] + [
                (alt.index, alt.route_geometry, alt.distance_miles, alt.duration_minutes) for alt in route_alternatives
            ]
            # Phase 3: adaptive NWS sample-point budget, computed once across every route in
            # this request (not a single fixed count per route) — see weather_exposure.
            # allocate_sample_budgets for the floor/ceiling/proportional-scaledown rules.
            sample_budgets = weather_exposure.allocate_sample_budgets([dist for _idx, _geom, dist, _dur in eval_specs])
            # Only the primary route (index 0) can reuse an already-confirmed-successful bridge
            # check; every alternate always gets its own fresh, independent Overpass lookup below.
            known_bridge_by_index = {0: bridge_clearance_alerts} if bridge_check_succeeded else {}
            if here_route:
                # HERE alternates are offered only when they break no known limit for this vehicle.
                known_bridge_by_index.update({alt.index: [] for alt in route_alternatives})
            eval_results = await asyncio.gather(
                *[
                    evaluate_route_weather_risk(
                        route_index=idx,
                        route_geometry=geom,
                        distance_miles=dist,
                        duration_minutes=dur,
                        departure_time=departure_time,
                        vehicle_type=vehicle_type,
                        bridge_alerts_enabled=bridge_alerts_enabled,
                        vehicle_height_ft=request.vehicle_height_ft,
                        known_bridge_alerts=known_bridge_by_index.get(idx),
                        sample_budget=budget,
                    )
                    for (idx, geom, dist, dur), budget in zip(eval_specs, sample_budgets)
                ],
                return_exceptions=True,
            )
            evaluated_routes: List[RouteWeatherRisk] = []
            for (idx, _geom, dist, dur), result in zip(eval_specs, eval_results):
                if isinstance(result, Exception):
                    logger.warning("route_risk_eval_failed route_index=%s route_id=%s: %s", idx, route_id, result)
                    evaluated_routes.append(RouteWeatherRisk(
                        route_index=idx,
                        distance_miles=dist,
                        duration_minutes=dur,
                        risk_score=0,
                        risk_level="unknown",
                        uncertain=True,
                        uncertainty_reason="Weather evaluation failed for this route.",
                        summary="Unable to evaluate this route.",
                        raw_risk_penalty=100.0,
                    ))
                else:
                    evaluated_routes.append(result)

            # Phase 3: cross-reference every route's hazards to classify shared (present on
            # every route, can't be avoided by rerouting) vs route-specific (avoidable) —
            # each route keeps its OWN real exposure numbers; a shared alert is never
            # collapsed into a single blended figure, so a route that only clips a corner of
            # the same polygon another route drives through the center of still shows that
            # real difference in its own hazard_exposures list.
            hazards_by_index = {r.route_index: r.hazard_exposures for r in evaluated_routes}
            shared_unique = weather_exposure.classify_shared_unique_exposure({
                idx: [
                    weather_exposure.HazardExposureResult(
                        alert_id=h.alert_id, event=h.event, severity=h.severity,
                        exposure_miles=h.exposure_miles, exposure_minutes=h.exposure_minutes,
                        exposure_method=h.exposure_method, entry_mile=h.entry_mile,
                        temporally_relevant=h.temporally_relevant, scaled_penalty=0.0, weight=h.weight,
                    )
                    for h in hazards
                ]
                for idx, hazards in hazards_by_index.items()
            })
            common_ids = set.intersection(*[
                {h.alert_id for h in hazards if h.exposure_method == "polygon_intersection"}
                for hazards in hazards_by_index.values()
            ]) if hazards_by_index else set()
            for r in evaluated_routes:
                shared_miles, shared_minutes, unique_miles, unique_minutes = shared_unique.get(
                    r.route_index, (0.0, 0, 0.0, 0)
                )
                r.shared_exposure_miles = shared_miles
                r.shared_exposure_minutes = shared_minutes
                r.unique_exposure_miles = unique_miles
                r.unique_exposure_minutes = unique_minutes
                for h in r.hazard_exposures:
                    if h.exposure_method == "polygon_intersection" and h.alert_id in common_ids:
                        h.shared_with_all_routes = True

            weather_reroute = select_weather_reroute(evaluated_routes)
        except Exception as exc:  # noqa: BLE001
            logger.warning("weather_reroute_assessment_failed route_id=%s: %s", route_id, exc)
            weather_reroute = None

    # Only a *confirmed* meaningfully-lower-risk alternative may claim "reroute
    # recommended" — never raw hazard severity alone, and never downgrade an existing
    # bridge-conflict recommendation set above.
    if not reroute_recommended and weather_reroute is not None and weather_reroute.comparison_outcome == "lower_risk_found":
        reroute_recommended = True
        reroute_reason = weather_reroute.message

    response = RouteWeatherResponse(
        id=route_id,
        origin=request.origin,
        destination=request.destination,
        stops=request.stops or [],
        departure_time=departure_time.isoformat(),
        total_duration_minutes=total_duration_minutes,
        total_distance_miles=round(total_distance, 1),
        route_geometry=route_geometry,
        waypoints=list(waypoints_weather),
        ai_summary=ai_summary,
        has_severe_weather=has_severe,
        packing_suggestions=packing_suggestions,
        weather_timeline=weather_timeline,
        # New fields
        safety_score=safety_score,
        hazard_alerts=hazard_alerts,
        road_conditions=road_conditions,
        weather_conditions=weather_conditions,
        rest_stops=rest_stops,
        optimal_departure=optimal_departure,
        trucker_warnings=trucker_warnings,
        vehicle_type=vehicle_type,
        # Road conditions and navigation
        bridge_clearance_alerts=bridge_clearance_alerts,
        bridge_alerts_enabled=bridge_alerts_enabled,
        bridge_check_succeeded=bridge_check_succeeded,
        clearance_status=clearance_status,
        routing_provider="here" if here_route else "mapbox",
        turn_by_turn=turn_by_turn,
        road_condition_summary=road_condition_summary,
        worst_road_condition=worst_road_condition,
        reroute_recommended=reroute_recommended,
        reroute_reason=reroute_reason,
        coverage_gaps_segments=coverage_gaps_segments,
        coverage_gaps_miles=coverage_gap_miles,
        hazard_status="pending",
        timings_ms=timings if TIMING_DEBUG else None,
        route_alternatives=route_alternatives,
        weather_reroute=weather_reroute,
    )
    
    mark("total")
    if TIMING_DEBUG:
        logger.info("route_weather_timings", extra={"route_id": route_id, "timings_ms": timings})

    # Save to database when configured
    try:
        if db is None:
            logger.warning("DB not initialized; skipping route save")
        else:
            route_doc = response.model_dump()
            if 'created_at' not in route_doc:
                route_doc['created_at'] = datetime.utcnow()
            await db.routes.insert_one(route_doc)
            logger.info(
                "route_saved",
                extra={
                    "route_id": response.id,
                    "origin": response.origin,
                    "destination": response.destination,
                    "created_at": str(route_doc.get('created_at')),
                },
            )
            logger.info(f"route_id_available_for_alerts route_id={route_id}")
    except Exception as e:
        logger.error(f"Error saving route: {e}", exc_info=True)
    
    return response


@api_router.get("/route/weather/alerts/{route_id}", response_model=HazardAlertsResponse)
async def get_route_weather_alerts(
    route_id: str,
    debug_route_alerts_key: Optional[str] = Header(None, alias="X-Route-Alerts-Debug-Key"),
):
    """Compute hazard/NWS alerts in a single follow-up call using cached context."""
    logger.info("route_alerts_request", extra={"route_id": route_id})
    debug_enabled_env = os.environ.get("ROUTE_ALERTS_DEBUG") in {"1", "true", "True", "on", "yes"}
    debug_header_allowed = DEBUG_ROUTE_ALERTS_KEY and debug_route_alerts_key == DEBUG_ROUTE_ALERTS_KEY
    debug_enabled = debug_enabled_env or debug_header_allowed
    debug_payload: Optional[Dict[str, Any]] = {} if debug_enabled else None
    ctx = await get_route_context_async(route_id)
    if not ctx:
        logger.warning("route_alerts_context_missing", extra={"route_id": route_id})
        return HazardAlertsResponse(
            route_id=route_id,
            hazard_alerts=[],
            alerts=[],
            road_conditions=[],
            weather_conditions=[],
            hazard_status="error",
            status="error",
            error="Route context expired or missing",
            debug_route_alerts=debug_payload if debug_enabled else None,
        )

    t0 = time.perf_counter()
    timings: Dict[str, float] = {}

    def mark(name: str):
        timings[name] = round((time.perf_counter() - t0) * 1000.0, 2)

    hazard_waypoints_data = ctx.get("hazard_waypoints", [])
    if not hazard_waypoints_data:
        logger.warning("route_alerts_missing_waypoints", extra={"route_id": route_id})
        return HazardAlertsResponse(
            route_id=route_id,
            hazard_alerts=[],
            alerts=[],
            road_conditions=[],
            weather_conditions=[],
            hazard_status="error",
            status="error",
            error="No hazard waypoints available",
            debug_route_alerts=debug_payload if debug_enabled else None,
        )

    try:
        departure_time = datetime.fromisoformat(ctx.get("departure_time"))
    except Exception:
        departure_time = datetime.utcnow()

    total_distance = ctx.get("total_distance_miles", 0.0)
    total_duration_minutes = ctx.get("total_duration_minutes", 0)
    route_geometry = ctx.get("route_geometry", "")
    geometry_index = build_geometry_mile_index(route_geometry) if route_geometry else {}

    stats_before = _snapshot_noaa_cache_stats()

    sample_miles = float(os.environ.get("ROUTE_ALERTS_SAMPLING_MILES", 10.0))
    max_points = int(os.environ.get("ROUTE_ALERTS_MAX_POINTS", 50))
    raw_waypoints = hazard_waypoints_data
    if raw_waypoints:
        try:
            hazard_waypoints_data = sample_route_points(raw_waypoints, sample_miles=sample_miles, max_points=max_points)
            # Ensure start/end anchors remain in the sample set
            if raw_waypoints[0] not in hazard_waypoints_data:
                hazard_waypoints_data.insert(0, raw_waypoints[0])
            if raw_waypoints[-1] not in hazard_waypoints_data:
                hazard_waypoints_data.append(raw_waypoints[-1])
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "route_alerts_sampling_error",
                extra={"route_id": route_id, "error": str(exc)},
            )
            hazard_waypoints_data = raw_waypoints

    hazard_total_waypoints = len(hazard_waypoints_data)

    sampled_points = [
        {
            "index": i,
            "lat": round(wp.get("lat", 0.0), 4),
            "lon": round(wp.get("lon", 0.0), 4),
        }
        for i, wp in enumerate(hazard_waypoints_data)
    ]
    logger.info(
        "route_alerts_sampled_points",
        extra={
            "route_id": route_id,
            "count": hazard_total_waypoints,
            "first3": sampled_points[:3],
            "last3": sampled_points[-3:],
            "sample_miles": sample_miles,
            "max_points": max_points,
        },
    )
    if debug_enabled:
        debug_payload["sampled_points_count"] = hazard_total_waypoints
        debug_payload["sampled_points"] = sampled_points
        debug_payload["sample_miles"] = sample_miles
        debug_payload["max_points"] = max_points

    is_alaska_route = any(
        (wp.get("lat") is not None and wp.get("lon") is not None and wp.get("lat") >= 50 and wp.get("lon") <= -130)
        for wp in hazard_waypoints_data
    )

    alaska_alerts_cache: Optional[List[WeatherAlert]] = None
    if is_alaska_route and hazard_waypoints_data:
        first_wp = hazard_waypoints_data[0]
        _alaska_alerts, _ = await get_noaa_alerts(first_wp.get("lat"), first_wp.get("lon"))
        alaska_alerts_cache = _alaska_alerts

    async def fetch_hazard_wp(wp_dict: Dict[str, Any], index: int, total: int) -> Optional[Tuple[int, WaypointWeather]]:
        try:
            wp = Waypoint(**wp_dict)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "route_alerts_waypoint_parse_failed",
                extra={"route_id": route_id, "idx": index, "error": str(exc)},
            )
            return None

        logger.info(
            "route_alerts_nws_fetch_start",
            extra={"route_id": route_id, "idx": index, "total": total, "lat": wp.lat, "lon": wp.lon},
        )

        # Hard cap each NWS call so one slow endpoint cannot block route alerts.
        try:
            weather = await asyncio.wait_for(get_noaa_weather(wp.lat, wp.lon), timeout=3.0)
        except asyncio.TimeoutError:
            logger.warning(
                "route_alerts_nws_weather_timeout",
                extra={"route_id": route_id, "idx": index, "lat": wp.lat, "lon": wp.lon, "timeout_s": 3},
            )
            return None
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "route_alerts_nws_weather_failed",
                extra={"route_id": route_id, "idx": index, "lat": wp.lat, "lon": wp.lon, "error": str(exc)},
            )
            return None

        if alaska_alerts_cache is not None:
            alerts = alaska_alerts_cache
        else:
            try:
                alerts, _ = await asyncio.wait_for(get_noaa_alerts(wp.lat, wp.lon), timeout=3.0)
            except asyncio.TimeoutError:
                logger.warning(
                    "route_alerts_nws_alerts_timeout",
                    extra={"route_id": route_id, "idx": index, "lat": wp.lat, "lon": wp.lon, "timeout_s": 3},
                )
                return None
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "route_alerts_nws_alerts_failed",
                    extra={"route_id": route_id, "idx": index, "lat": wp.lat, "lon": wp.lon, "error": str(exc)},
                )
                return None

        logger.info(
            "route_alerts_nws_fetch_done",
            extra={
                "route_id": route_id,
                "idx": index,
                "lat": wp.lat,
                "lon": wp.lon,
                "features_count": len(alerts or []),
                "first_event": (alerts[0].event if alerts else None),
            },
        )
        return index, WaypointWeather(waypoint=wp, weather=weather, alerts=alerts)

    try:
        logger.info(
            "route_alerts_fetch_start",
            extra={"route_id": route_id, "waypoints": hazard_total_waypoints},
        )
        hazard_tasks = [asyncio.create_task(fetch_hazard_wp(wp, i, hazard_total_waypoints)) for i, wp in enumerate(hazard_waypoints_data)]
        done, pending = await asyncio.wait(hazard_tasks, timeout=15.0)

        if pending:
            logger.warning(
                "route_alerts_fetch_timeout",
                extra={
                    "route_id": route_id,
                    "timeout_s": 15,
                    "completed": len(done),
                    "timed_out": len(pending),
                },
            )
            for task in pending:
                task.cancel()
            with contextlib.suppress(Exception):
                await asyncio.gather(*pending, return_exceptions=True)

        completed_results: List[Tuple[int, WaypointWeather]] = []
        for task in done:
            with contextlib.suppress(Exception):
                result = task.result()
                if result is not None:
                    completed_results.append(result)

        completed_results.sort(key=lambda item: item[0])
        hazard_waypoints_weather = [item[1] for item in completed_results]
        mark("alerts_fetch")

        per_point_features = [
            {
                "idx": i,
                "lat": round(hwp.waypoint.lat, 4),
                "lon": round(hwp.waypoint.lon, 4),
                "features_count": len(hwp.alerts or []),
                "first_event": (hwp.alerts[0].event if hwp.alerts else None),
                "first_feature_id": (
                    (
                        hwp.alerts[0].id
                        or hwp.alerts[0].model_dump().get("id")
                        or hwp.alerts[0].model_dump().get("@id")
                    )
                    if hwp.alerts
                    else None
                ),
            }
            for i, hwp in enumerate(hazard_waypoints_weather)
        ]
        logger.info(
            "route_alerts_points_features",
            extra={"route_id": route_id, "sample_points_count": hazard_total_waypoints, "points": per_point_features},
        )
        if debug_enabled:
            debug_payload["per_point_features"] = per_point_features
            debug_payload["per_point_alert_counts"] = [
                {"idx": item.get("idx"), "count": item.get("features_count", 0)}
                for item in per_point_features
            ]

        hazard_alerts = generate_hazard_alerts(
            list(hazard_waypoints_weather),
            departure_time,
            total_route_miles=total_distance,
            total_route_minutes=total_duration_minutes,
            route_id=route_id,
        )

        deduped_alerts: List[HazardAlert] = []
        seen_ids = set()
        for alert in hazard_alerts:
            alert_id = getattr(alert, "id", None) or getattr(alert, "alert_id", None)
            if alert_id:
                if alert_id in seen_ids:
                    continue
                seen_ids.add(alert_id)
            deduped_alerts.append(alert)
        hazard_alerts = deduped_alerts

        def _alert_union_id(alert: WeatherAlert) -> str:
            props = alert.properties or alert.model_dump()
            for candidate in [props.get("id"), props.get("@id"), getattr(alert, "id", None)]:
                if candidate:
                    return str(candidate)
            return str(uuid.uuid4())

        nws_raw_count = 0
        # Keep raw NWS features and attach computed distance/ETA; avoid synthetic card synthesis.
        union_raw: Dict[str, Dict[str, Any]] = {}

        for idx, wp_weather in enumerate(hazard_waypoints_weather):
            wp_distance = wp_weather.waypoint.distance_from_start or 0.0
            wp_eta = wp_weather.waypoint.eta_minutes or 0
            if wp_distance == 0.0 and hazard_total_waypoints > 1:
                wp_distance = round(total_distance * (idx / max(1, hazard_total_waypoints - 1)), 2)
            if wp_eta == 0 and total_duration_minutes:
                wp_eta = int(total_duration_minutes * (idx / max(1, hazard_total_waypoints - 1)))

            for alert in getattr(wp_weather, "alerts", [])[:ALERTS_PER_WAYPOINT] or []:
                if not alert:
                    continue
                nws_raw_count += 1
                alert_id = _alert_union_id(alert)
                # Keep the closest distance/ETA for the same alert id.
                if alert_id in union_raw:
                    existing = union_raw[alert_id]
                    if wp_distance < (existing.get("distance_miles") or float("inf")):
                        existing["distance_miles"] = wp_distance
                        existing["eta_minutes"] = wp_eta
                    continue

                union_raw[alert_id] = {
                    "alert": alert,
                    "distance_miles": wp_distance,
                    "eta_minutes": wp_eta,
                }

        # Build returned cards directly from raw NWS alerts, preserving properties.
        union_list: List[HazardAlert] = []
        for alert_id, payload in union_raw.items():
            raw_alert: WeatherAlert = payload.get("alert")
            props = raw_alert.properties or raw_alert.model_dump()
            event_name = props.get("event") or raw_alert.event or raw_alert.headline or "Weather Alert"
            headline = props.get("headline") or raw_alert.headline or event_name
            eta_mins = int((payload.get("distance_miles", 0.0) / DEFAULT_ROUTE_SPEED_MPH) * 60) if payload.get("distance_miles") else payload.get("eta_minutes")

            union_list.append(
                HazardAlert(
                    type="weather",
                    severity=(props.get("severity") or raw_alert.severity or "Unknown"),
                    distance_miles=payload.get("distance_miles"),
                    eta_minutes=eta_mins,
                    message=f"{event_name} in {eta_mins} minutes" if eta_mins is not None else event_name,
                    recommendation=raw_alert.instruction or "Use caution along your route.",
                    countdown_text=f"{event_name} in {eta_mins} minutes" if eta_mins is not None else event_name,
                    event=event_name,
                    headline=headline,
                    description=props.get("description") or raw_alert.description,
                    full_description=props.get("description") or raw_alert.description,
                    instruction=raw_alert.instruction,
                    areaDesc=props.get("areaDesc") or raw_alert.areas,
                    onset=props.get("onset") or raw_alert.onset or raw_alert.effective,
                    expires=props.get("expires") or raw_alert.expires or raw_alert.ends,
                    properties=props,
                    alert_id=alert_id,
                    id=alert_id,
                    alert_level=props.get("severity") or raw_alert.severity,
                )
            )

        union_list.sort(key=lambda card: card.distance_miles if card.distance_miles is not None else float("inf"))
        returned_cards = union_list[:ALERTS_RETURN_LIMIT]

        logger.info(
            "route_alerts_union_summary",
            extra={
                "route_id": route_id,
                "raw_union_count": nws_raw_count,
                "dedup_count": len(union_list),
                "returned_count": len(returned_cards),
                "returned_ids": [card.alert_id for card in returned_cards if card.alert_id],
                "returned_events": [card.event or card.message for card in returned_cards],
            },
        )
        logger.info(
            "route_alerts_union_debug",
            extra={
                "route_id": route_id,
                "raw_features_total": nws_raw_count,
                "dedup_count": len(union_list),
                "returned_events": [card.event or card.message for card in returned_cards],
            },
        )
        if debug_enabled:
            debug_payload["union_summary"] = {
                "raw_union_count": nws_raw_count,
                "dedup_count": len(union_list),
                "returned_count": len(returned_cards),
                "returned_ids": [card.alert_id for card in returned_cards if card.alert_id],
                "returned_events": [card.event or card.message for card in returned_cards],
            }
            debug_payload["returned_unique_alert_ids"] = [card.alert_id for card in returned_cards if card.alert_id]

        await hydrate_alert_roads_from_geometry(hazard_alerts, geometry_index)
        road_conditions = build_condition_segments(hazard_alerts, category="road")
        weather_conditions = build_condition_segments(hazard_alerts, category="weather")
        mark("hazard_build")

        stats_after = _snapshot_noaa_cache_stats()
        stats_delta = {k: stats_after.get(k, 0) - stats_before.get(k, 0) for k in stats_after}
        logger.info(
            "noaa_cache_diagnostics",
            extra={
                "route_id": route_id,
                "weather_hits": stats_delta.get("weather_hits", 0),
                "weather_misses": stats_delta.get("weather_misses", 0),
                "alerts_hits": stats_delta.get("alerts_hits", 0),
                "alerts_misses": stats_delta.get("alerts_misses", 0),
                "nws_http_calls": stats_delta.get("nws_http_calls", 0),
            },
        )

        status_value = "ready"

        logger.info(
            "route_alerts_ready",
            extra={
                "route_id": route_id,
                "alerts_count": len(hazard_alerts),
                "union_raw_count": nws_raw_count,
                "union_dedup_count": len(union_list),
                "union_returned_count": len(returned_cards),
                "union_ids": [card.alert_id for card in returned_cards if card.alert_id],
                "nws_requests": hazard_total_waypoints,
                "ms_fetch": timings.get("alerts_fetch"),
                "ms_total": timings.get("hazard_build"),
            },
        )

        if TIMING_DEBUG:
            logger.info(
                "route_weather_alerts_timings",
                extra={"route_id": route_id, "timings_ms": timings},
            )

        return HazardAlertsResponse(
            route_id=route_id,
            hazard_alerts=hazard_alerts,
            alerts=hazard_alerts + returned_cards,
            weather_alert_cards=hazard_alerts + returned_cards,
            road_conditions=road_conditions,
            weather_conditions=weather_conditions,
            hazard_status=status_value,
            status=status_value,
            timings_ms=timings if TIMING_DEBUG else None,
            debug_route_alerts=debug_payload if debug_enabled else None,
        )
    except Exception as exc:
        logger.error("route_alerts_fetch_failed", exc_info=True, extra={"route_id": route_id})
        return HazardAlertsResponse(
            route_id=route_id,
            hazard_alerts=[],
            alerts=[],
            road_conditions=[],
            weather_conditions=[],
            hazard_status="error",
            status="error",
            error=str(exc),
            timings_ms=timings if TIMING_DEBUG else None,
            debug_route_alerts=debug_payload if debug_enabled else None,
        )


@api_router.get("/routes/history", response_model=List[SavedRoute])
async def get_route_history(
    authorization: Optional[str] = Header(None),
):
    """Get recent route history for the authenticated user."""
    if db is None:
        logger.warning("Database not available for route history")
        return []

    # Extract user_id from JWT — silently return empty list for unauthenticated requests.
    user_id: Optional[str] = None
    if authorization and authorization.startswith("Bearer ") and _verify_token:
        token = authorization.split(" ")[1]
        payload = _verify_token(token, "access")
        if payload:
            user_id = payload.get("sub")

    if not user_id:
        return []

    try:
        routes = await db.routes.find({"user_id": user_id}).sort("created_at", -1).limit(10).to_list(length=10)
        logger.info(
            "route_history_fetched",
            extra={
                "user_id": user_id,
                "count": len(routes),
                "ids": [str(r.get('_id', r.get('id'))) for r in routes[:5]],
            },
        )
        history = [
            SavedRoute(
                id=str(r.get('_id', r.get('id'))),
                origin=r.get('origin', ''),
                destination=r.get('destination', ''),
                stops=r.get('stops', []),
                is_favorite=r.get('is_favorite', False),
                created_at=r.get('created_at', datetime.utcnow()),
            )
            for r in routes
            if r.get('origin') and r.get('destination')
        ]
        return history
    except Exception as e:
        logger.error(f"Error fetching route history: {e}")
        return []

@api_router.get("/routes/favorites", response_model=List[SavedRoute])
async def get_favorite_routes():
    """Get favorite routes."""
    if db is None:
        logger.warning("Database not available for favorites")
        return []
    try:
        routes = await db.favorites.find().sort("created_at", -1).limit(20).to_list(20)
        logger.info("Favorites fetched: count=%s", len(routes))
        return [SavedRoute(
            id=r.get('id', str(r.get('_id'))),
            origin=r['origin'],
            destination=r['destination'],
            stops=r.get('stops', []),
            is_favorite=True,
            created_at=r.get('created_at', datetime.utcnow())
        ) for r in routes]
    except Exception as e:
        logger.error(f"Error fetching favorites: {e}")
        return []

@api_router.post("/routes/favorites")
async def add_favorite_route(request: FavoriteRouteRequest):
    """Add a route to favorites."""
    if db is None:
        logger.warning("Database not available for favorites")
        raise HTTPException(status_code=503, detail="Database not available. Favorites require database connection.")
    try:
        favorite = {
            "id": str(uuid.uuid4()),
            "origin": request.origin,
            "destination": request.destination,
            "stops": [s.model_dump() for s in (request.stops or [])],
            "name": request.name or f"{request.origin} to {request.destination}",
            "is_favorite": True,
            "created_at": datetime.utcnow()
        }
        await db.favorites.insert_one(favorite)
        logger.info("Favorite saved id=%s origin=%s destination=%s stops=%s", favorite["id"], favorite["origin"], favorite["destination"], len(favorite.get("stops", [])))
        return {"success": True, "id": favorite["id"]}
    except Exception as e:
        logger.error(f"Error saving favorite: {e}")
        raise HTTPException(status_code=500, detail="Could not save favorite")

@api_router.delete("/routes/favorites/{route_id}")
async def remove_favorite_route(route_id: str):
    """Remove a route from favorites."""
    if db is None:
        logger.warning("Database not available for favorites")
        raise HTTPException(status_code=503, detail="Database not available. Favorites require database connection.")
    try:
        from bson import ObjectId
        # Try custom id field first
        result = await db.favorites.delete_one({"id": route_id})
        if result.deleted_count == 0:
            # Try with MongoDB ObjectId
            try:
                result = await db.favorites.delete_one({"_id": ObjectId(route_id)})
            except:
                pass
        if result.deleted_count == 0:
            raise HTTPException(status_code=404, detail="Favorite not found")
        logger.info("Favorite removed id=%s deleted=%s", route_id, result.deleted_count)
        return {"success": True}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error removing favorite: {e}")
        raise HTTPException(status_code=500, detail="Could not remove favorite")

@api_router.get("/routes/{route_id}", response_model=RouteWeatherResponse)
async def get_route_by_id(route_id: str):
    """Get a specific route by ID."""
    if db is None:
        logger.warning("Database not available for route lookup")
        raise HTTPException(status_code=503, detail="Database not available")
    try:
        route = await db.routes.find_one({"id": route_id})
        if not route:
            raise HTTPException(status_code=404, detail="Route not found")
        return RouteWeatherResponse(**route)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error fetching route {route_id}: {e}")
        raise HTTPException(status_code=500, detail="Error fetching route")

# Geocode endpoints under dedicated router
@geocode_router.post("")
async def geocode(location: str):
    """Geocode a location string."""
    logger.info("Geocode request location=%s", location)
    require_mapbox_token()
    coords = await geocode_location(location)
    if not coords:
        logger.warning("Geocode not found location=%s", location)
        raise HTTPException(status_code=404, detail="Location not found")
    logger.info(
        "Geocode success location=%s lat=%.5f lon=%.5f",
        location,
        coords.get("lat", 0.0),
        coords.get("lon", 0.0),
    )
    return coords

@geocode_router.get("/autocomplete")
async def autocomplete_location(query: str, limit: int = 5):
    """Get autocomplete suggestions for a location query using Mapbox."""
    if not query or len(query) < 2:
        return []

    logger.info("Autocomplete start query=%s limit=%s", query, limit)
    require_mapbox_token()
    
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            url = f"https://api.mapbox.com/geocoding/v5/mapbox.places/{query}.json"
            params = {
                'access_token': MAPBOX_ACCESS_TOKEN,
                'autocomplete': 'true',
                'types': 'place,locality,address,poi',
                'country': 'US,PR,VI,GU,AS',  # US + Puerto Rico + Virgin Islands + Guam + American Samoa
                'limit': limit
            }
            response = await client.get(url, params=params)
            logger.info(
                "Autocomplete response status=%s query=%s", response.status_code, query
            )
            response.raise_for_status()
            data = response.json()
            
            suggestions = []
            for feature in data.get('features', []):
                place_name = feature.get('place_name', '')
                text = feature.get('text', '')
                
                # Extract components
                context = feature.get('context', [])
                region = ''
                for ctx in context:
                    if ctx.get('id', '').startswith('region'):
                        region = ctx.get('short_code', '').replace('US-', '').replace('PR-', 'PR').replace('VI-', 'VI')
                        break
                
                suggestions.append({
                    'place_name': place_name,
                    'short_name': f"{text}, {region}" if region else text,
                    'coordinates': feature.get('center', []),
                })
            
            logger.info("Autocomplete success query=%s suggestions=%s", query, len(suggestions))
            return suggestions
    except httpx.HTTPStatusError as exc:  # noqa: BLE001
        body = exc.response.text[:200] if exc.response is not None else ""
        status = exc.response.status_code if exc.response is not None else "?"
        logger.warning("Autocomplete HTTP error status=%s query=%s body=%s", status, query, body)
        raise
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Autocomplete error for '{query}': {e}")
        raise HTTPException(status_code=500, detail="Autocomplete failed")

# ==================== Billing ====================

# STRIPE DISABLED - Google Play submission - do not delete
"""
class BillingVerifyRequest(BaseModel):
    platform: str  # "android" or "ios"
    product_id: str  # "boondocking_pro_monthly" or "boondocking_pro_yearly"
    purchase_token: str

"""


DEFAULT_CHECKOUT_ORIGIN = "https://routecastweather.com"


def _normalize_origin(origin_url: Optional[str]) -> str:
    if origin_url and origin_url.startswith("http"):
        return origin_url.rstrip("/")
    return DEFAULT_CHECKOUT_ORIGIN


def _stripe_price_for_plan(plan: str) -> str:
    """Map plan name to Stripe price ID.  Explicit if/elif so a missing env var
    for one plan never silently falls through to the other plan's price."""
    plan = (plan or "monthly").lower()
    if plan == "monthly":
        price_id = STRIPE_PRICE_MONTHLY
    elif plan == "yearly":
        price_id = STRIPE_PRICE_YEARLY
    else:
        raise HTTPException(status_code=400, detail=f"Invalid plan: {plan!r}")

    if not price_id:
        logger.error(f"[CHECKOUT] Stripe price ID not configured for plan={plan!r}")
        raise HTTPException(
            status_code=500,
            detail=f"Stripe price ID not configured for plan '{plan}'"
        )
    logger.info(f"[CHECKOUT] plan={plan!r} → price_id={price_id!r}")
    return price_id


def _plan_for_price_id(price_id: str) -> Optional[str]:
    if not price_id:
        return None
    if price_id == STRIPE_PRICE_MONTHLY:
        return "monthly"
    if price_id == STRIPE_PRICE_YEARLY:
        return "yearly"
    return None


async def _create_checkout_session(plan: str, origin_url: Optional[str]):
    plan = (plan or "monthly").lower()
    logger.info(f"[CHECKOUT] _create_checkout_session: plan={plan!r}")

    if not STRIPE_API_KEY:
        raise HTTPException(status_code=500, detail="Stripe API key not configured")

    price_id = _stripe_price_for_plan(plan)
    base_origin = _normalize_origin(origin_url)

    success_url = f"{base_origin}/subscribe/success?session_id={{CHECKOUT_SESSION_ID}}"
    cancel_url = f"{base_origin}/subscribe/cancel"

    try:
        session = await asyncio.to_thread(
            stripe.checkout.Session.create,
            mode="subscription",
            line_items=[{"price": price_id, "quantity": 1}],
            success_url=success_url,
            cancel_url=cancel_url,
            subscription_data={"trial_period_days": 7},
            payment_method_collection="always",
        )
        return session
    except stripe.error.StripeError as e:
        logger.error("[STRIPE] Checkout session error", exc_info=True)
        raise HTTPException(status_code=502, detail="Unable to start checkout") from e
    except Exception as e:
        logger.error("[STRIPE] Unexpected checkout error", exc_info=True)
        raise HTTPException(status_code=500, detail="Unable to start checkout") from e


@api_router.post("/subscription/checkout", response_model=SubscriptionCheckoutResponse)
async def subscription_checkout(
    request: SubscriptionCheckoutRequest,
    http_request: Request,
    authorization: Optional[str] = Header(None),
):
    """Create a Stripe Checkout session.

    Guards:
    - Must be authenticated (valid Bearer JWT).
    - Must have a verified email address.  Unverified users are rejected with
      403 so we don't create junk Stripe customers.
    """
    # ── auth guard ──────────────────────────────────────────────────────────────
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Not authenticated")

    if _verify_token and _get_user_by_id:
        token = authorization.split(" ")[1]
        payload = _verify_token(token, "access")
        if not payload:
            raise HTTPException(status_code=401, detail="Invalid or expired token")

        db = http_request.app.state.db
        user_id = payload.get("sub")
        user_doc = await _get_user_by_id(db, user_id) if user_id else None

        if not user_doc:
            raise HTTPException(status_code=401, detail="User not found")

        if not user_doc.get("email_verified", False):
            raise HTTPException(
                status_code=403,
                detail="Email address must be verified before starting a subscription."
            )

    session = await _create_checkout_session(request.plan, request.origin_url)
    return SubscriptionCheckoutResponse(checkout_url=session.url, session_id=session.id)


@api_router.get("/subscription/checkout-session")
async def get_checkout_session(session_id: str):
    """Validate a Stripe Checkout session and return plan/status for client analytics.

    Requires Stripe to confirm the session is completed; otherwise returns 400.
    """
    if not STRIPE_API_KEY:
        raise HTTPException(status_code=500, detail="Stripe API key not configured")

    try:
        session = await asyncio.to_thread(
            stripe.checkout.Session.retrieve,
            session_id,
            expand=["line_items.data.price", "subscription"],
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("[CHECKOUT] Failed to retrieve session %s: %s", session_id, exc)
        raise HTTPException(status_code=400, detail="Invalid checkout session")

    status = session.get("status")
    payment_status = session.get("payment_status")
    if status != "complete" and payment_status not in {"paid", "no_payment_required"}:
        raise HTTPException(status_code=400, detail="Checkout not completed")

    line_items = (session.get("line_items") or {}).get("data") or []
    price_id = None
    amount_total = session.get("amount_total")
    currency = session.get("currency")
    if line_items:
        price = (line_items[0].get("price") or {})
        price_id = price.get("id")
        if amount_total is None:
            amount_total = line_items[0].get("amount_total")
        if currency is None:
            currency = line_items[0].get("currency")

    plan = _plan_for_price_id(price_id)
    sub_status = None
    subscription = session.get("subscription")
    if isinstance(subscription, dict):
        sub_status = subscription.get("status")
    elif isinstance(subscription, str):
        try:
            sub_obj = await asyncio.to_thread(stripe.Subscription.retrieve, subscription)
            sub_status = sub_obj.get("status")
        except Exception:
            sub_status = None

    if sub_status and sub_status not in {"trialing", "active"}:
        raise HTTPException(status_code=400, detail="Subscription not active or trialing")

    return {
        "plan": plan,
        "status": sub_status or status,
        "amount": (amount_total or 0) / 100 if amount_total is not None else None,
        "currency": currency,
    }

# STRIPE DISABLED - Google Play submission - do not delete
# @api_router.post("/billing/verify", response_model=dict)
# async def verify_purchase(request: BillingVerifyRequest):
#     """
#     Verify a purchase token with Google Play or App Store.
#     
#     Returns entitlement status including expiration date.
#     STUB IMPLEMENTATION - returns mock responses for development.
#     """
#     try:
#         logger.info(f"[BILLING] Verifying purchase: platform={request.platform}, product={request.product_id}")
#         
#         verification_request = VerificationRequest(
#             platform=request.platform,
#             product_id=request.product_id,
#             purchase_token=request.purchase_token,
#         )
#         
#         result = await billing_verifier.verify_purchase(verification_request)
#         
#         return {
#             "isPro": result.is_pro,
#             "productId": result.product_id,
#             "expireAt": result.expire_at,
#             "error": result.error,
#         }
#     except Exception as e:
#         logger.error(f"[BILLING] Verification error: {str(e)}")
#         raise HTTPException(status_code=500, detail=str(e))


# ==================== Subscription/Billing Endpoints ====================

@api_router.post("/billing/validate-subscription", response_model=SubscriptionResponse)
async def validate_subscription(request: SubscriptionRequest):
    """
    Validate a subscription ID (stubbed for Google Play Billing integration).
    
    Currently returns success for all valid subscription IDs.
    In production, this would validate against Google Play API.
    
    Logging: Premium feature access tracked here
    """
    logger.info(f"[PREMIUM] Validating subscription: {request.subscription_id}")
    
    try:
        # TODO: Integrate with Google Play Billing API
        # For now, accept test subscription IDs
        test_subscriptions = [
            'routecast_pro_monthly',
            'routecast_pro_annual',
            'test_subscription',
        ]
        
        is_valid = request.subscription_id in test_subscriptions
        
        if is_valid:
            logger.info(f"[PREMIUM] Subscription validated: {request.subscription_id}")
            
            # Save subscription to database
            await db.subscriptions.update_one(
                {'subscription_id': request.subscription_id},
                {
                    '$set': {
                        'subscription_id': request.subscription_id,
                        'status': 'active',
                        'created_at': datetime.utcnow(),
                        'last_validated': datetime.utcnow(),
                    }
                },
                upsert=True
            )
        
        return SubscriptionResponse(
            is_valid=is_valid,
            subscription_id=request.subscription_id,
            message='Subscription validated' if is_valid else 'Invalid subscription'
        )
    except Exception as e:
        logger.error(f"[BILLING] Error validating subscription: {e}")
        # Graceful fallback - don't hard block
        return SubscriptionResponse(
            is_valid=False,
            subscription_id=request.subscription_id,
            message='Unable to validate subscription at this time'
        )

@api_router.get("/billing/features")
async def get_feature_gating_info():
    """
    Get information about which features are free vs. premium.
    
    Used by frontend to show accurate "Upgrade to unlock" messaging.
    """
    logger.info("[PREMIUM] Feature gating info requested")
    
    return {
        'free_features': [
            'weather_warnings',
            'road_surface_warnings',
            'bridge_height_alerts',
            'live_radar',
            'time_departure_changes',
            'basic_ai_chat',
            'major_weather_alerts',
            'google_maps',
            'recent_favorites',
            'basic_push_alerts',
        ],
        'premium_features': [
            'future_weather_forecast',
            'radar_playback_history',
            'advanced_push_alerts',
            'predictive_storm_alerts',
        ],
        'tiers': [
            {
                'id': 'routecast_pro_monthly',
                'name': 'Routecast Pro',
                'price': 4.99,
                'billing_period': 'monthly',
                'currency': 'USD',
            },
            {
                'id': 'routecast_pro_annual',
                'name': 'Routecast Pro',
                'price': 29.99,
                'billing_period': 'annual',
                'currency': 'USD',
                'savings': '40%',
            },
        ]
    }

# ==================== Feature Endpoints ====================

@api_router.post("/road-passability", response_model=RoadPassabilityResponse)
async def assess_road_passability(request: RoadPassabilityRequest):
    """
    Assess road passability and conditions along a route segment.
    """
    logger.info("[road-passability] assessment requested")

    # Call pure domain service
    try:
        result = RoadPassabilityService.assess_road_passability(
            precip_72h=request.precip_72h,
            slope_pct=request.slope_pct,
            min_temp_f=request.min_temp_f,
            soil_type=request.soil_type,
        )
        
        # Convert domain result to API response
        return RoadPassabilityResponse(
            passability_score=result.passability_score,
            condition_assessment=result.condition_assessment,
            advisory=result.advisory,
            min_clearance_cm=result.min_clearance_cm,
            recommended_vehicle_type=result.recommended_vehicle_type,
            needs_four_x_four=result.risks.four_x_four_recommended,
            risks={
                'mud_risk': result.risks.mud_risk,
                'ice_risk': result.risks.ice_risk,
                'deep_rut_risk': result.risks.deep_rut_risk,
                'high_clearance_recommended': result.risks.high_clearance_recommended,
                'four_x_four_recommended': result.risks.four_x_four_recommended,
            },
            is_premium_locked=False,
        )
    except ValueError as e:
        logger.error(f"[road-passability] Invalid parameters: {e}")
        raise HTTPException(
            status_code=400,
            detail=f"Invalid parameters: {str(e)}"
        )
    except Exception as e:
        logger.error(f"[road-passability] Error assessing road passability: {e}")
        raise HTTPException(
            status_code=500,
            detail="Unable to assess road passability at this time"
        )

@api_router.post("/solar-forecast", response_model=SolarForecastResponse)
async def forecast_solar_energy(request: SolarForecastRequest):
    """
    Forecast daily solar energy generation for a boondocking location.
    
    PREMIUM FEATURE - Requires active subscription.
    
    Args:
        lat: Latitude (-90 to 90)
        lon: Longitude (-180 to 180)
        date_range: List of ISO format dates
        panel_watts: Solar panel capacity in watts (>0)
        shade_pct: Average shade percentage (0-100)
        cloud_cover: List of cloud cover percentages (0-100) per date
        subscription_id: Optional subscription ID for premium access validation
    
    Returns a daily Wh/day list with advisory.
    """
    logger.info("[solar-forecast] forecast requested")

    # Call pure domain service
    try:
        result = SolarForecastService.forecast_daily_wh(
            lat=request.lat,
            lon=request.lon,
            date_range=request.date_range,
            panel_watts=request.panel_watts,
            shade_pct=request.shade_pct,
            cloud_cover=request.cloud_cover,
        )

        logger.info("[solar-forecast] forecast completed")

        # Derive peak sun hours: Wh produced by a 1W panel under clear-sky conditions
        # (only meaningful when shade_pct=0 and cloud_cover=[0], i.e. the reference call)
        psh: Optional[float] = None
        if result.daily_wh and len(result.daily_wh) > 0 and request.panel_watts > 0:
            raw_psh = result.daily_wh[0] / request.panel_watts
            psh = round(max(0.1, min(16.0, raw_psh)), 2)

        # Convert domain result to API response
        return SolarForecastResponse(
            daily_wh=result.daily_wh,
            dates=result.dates,
            panel_watts=result.panel_watts,
            shade_pct=result.shade_pct,
            advisory=result.advisory,
            peak_sun_hours=psh,
            is_premium_locked=False,
        )
    except ValueError as e:
        logger.error(f"[solar-forecast] Invalid parameters: {e}")
        raise HTTPException(
            status_code=400,
            detail=f"Invalid parameters: {str(e)}"
        )
    except Exception as e:
        logger.error(f"[solar-forecast] Error forecasting solar energy: {e}")
        raise HTTPException(
            status_code=500,
            detail="Unable to forecast solar energy at this time"
        )

@api_router.post("/propane-usage", response_model=PropaneUsageResponse)
async def estimate_propane_usage(request: PropaneUsageRequest):
    """
    Estimate daily propane consumption for RV boondocking.
    
    """
    logger.info("[propane-usage] estimate requested")

    # Call pure domain service
    try:
        daily_lbs = PropaneUsageService.estimate_lbs_per_day(
            furnace_btu=request.furnace_btu,
            duty_cycle_pct=request.duty_cycle_pct,
            nights_temp_f=request.nights_temp_f,
            people=request.people,
        )
        
        # Generate advisory text
        advisory = PropaneUsageService.format_advisory(
            furnace_btu=request.furnace_btu,
            duty_cycle_pct=request.duty_cycle_pct,
            nights_temp_f=request.nights_temp_f,
            people=request.people,
            daily_lbs=daily_lbs,
        )

        logger.info("[propane-usage] estimate completed")

        # Convert domain result to API response
        return PropaneUsageResponse(
            daily_lbs=daily_lbs,
            nights_temp_f=request.nights_temp_f,
            furnace_btu=request.furnace_btu,
            duty_cycle_pct=request.duty_cycle_pct,
            people=request.people,
            advisory=advisory,
            is_premium_locked=False,
        )
    except ValueError as e:
        logger.error(f"[propane-usage] Invalid parameters: {e}")
        raise HTTPException(
            status_code=400,
            detail=f"Invalid parameters: {str(e)}"
        )
    except Exception as e:
        logger.error(f"[propane-usage] Error estimating propane usage: {e}")
        raise HTTPException(
            status_code=500,
            detail="Unable to estimate propane usage at this time"
        )

@api_router.post("/water-budget", response_model=WaterBudgetResponse)
async def estimate_water_budget(request: WaterBudgetRequest):
    """
    Estimate days remaining before water tanks run out during boondocking.
    
    PREMIUM FEATURE - Requires active subscription.
    
    Water usage model:
    - Fresh water: 2 gal/person/day for drinking & cooking
    - Gray water: 2 gal/person/day for sinks + shower water (33 gal/shower)
    - Black water: 1 gal/person/day for toilet + hand wash
    - Temperature adjustment: 1.2x usage in hot weather, 0.85x in cool weather
    - Days remaining: min(fresh_days, gray_days, black_days) - limited by first tank
    
    Args:
        fresh_gal: Fresh water tank capacity in gallons
        gray_gal: Gray water tank capacity in gallons
        black_gal: Black water tank capacity in gallons
        people: Number of people in RV (default: 2)
        showers_per_week: Showers per week (default: 2)
        hot_days: Whether it's hot weather (affects water usage)
        subscription_id: Optional subscription ID for premium access validation
    
    Returns:
        - If premium locked: paywall message
        - If authorized: days_remaining with limiting_factor and daily usage breakdown
    
    Logging: All premium feature access logged with [PREMIUM] prefix
    """
    logger.info(f"[PREMIUM] Water budget estimate requested")
    
    # Check premium entitlement
    require_premium(request.subscription_id, WATER_BUDGET)
    
    # Call pure domain service
    try:
        result = WaterBudgetService.days_remaining_with_breakdown(
            fresh_gal=request.fresh_gal,
            gray_gal=request.gray_gal,
            black_gal=request.black_gal,
            people=request.people,
            showers_per_week=request.showers_per_week,
            hot_days=request.hot_days,
        )
        
        logger.info(f"[PREMIUM] Water budget estimate completed successfully")
        
        # Convert domain result to API response
        return WaterBudgetResponse(
            days_remaining=result.days_remaining,
            limiting_factor=result.limiting_factor,
            daily_fresh_gal=result.daily_fresh_gal,
            daily_gray_gal=result.daily_gray_gal,
            daily_black_gal=result.daily_black_gal,
            advisory=result.advisory,
            is_premium_locked=False,
        )
    except ValueError as e:
        logger.error(f"[PREMIUM] Invalid parameters for water budget: {e}")
        raise HTTPException(
            status_code=400,
            detail=f"Invalid parameters: {str(e)}"
        )
    except Exception as e:
        logger.error(f"[PREMIUM] Unexpected error estimating water budget: {e}")
        raise HTTPException(
            status_code=500,
            detail="Unable to estimate water budget at this time"
        )

# ==================== Terrain Shade Endpoints ====================

@api_router.post("/terrain/sun-path", response_model=TerrainShadeResponse)
async def estimate_solar_path(request: TerrainShadeRequest):
    """Calculate hourly solar elevation path for boondocking location."""
    try:
        from datetime import datetime as dt
        date_obj = dt.fromisoformat(request.date).date()
        slots = TerrainShadeService.sun_path(request.latitude, request.longitude, date_obj)
        shade_factor = TerrainShadeService.shade_blocks(
            request.tree_canopy_pct,
            request.horizon_obstruction_deg
        )
        exposure_hours = TerrainShadeService.sun_exposure_hours(
            request.latitude,
            request.longitude,
            date_obj,
            request.tree_canopy_pct,
            request.horizon_obstruction_deg
        )
        response_slots = [
            SunPathSlotResponse(
                hour=slot.hour,
                sun_elevation_deg=slot.sun_elevation_deg,
                usable_sunlight_fraction=slot.usable_sunlight_fraction,
                time_label=slot.time_label
            )
            for slot in slots
        ]
        return TerrainShadeResponse(
            sun_path_slots=response_slots,
            shade_factor=round(shade_factor, 3),
            exposure_hours=round(exposure_hours, 1),
            is_premium_locked=False,
        )
    except ValueError as e:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid parameters: {str(e)}"
        )
    except Exception as e:
        logger.exception("[terrain/sun-path] failed", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="Unable to calculate solar path at this time"
        )

@api_router.post("/terrain/shade-blocks", response_model=TerrainShadeResponse)
async def estimate_shade_blocking(request: TerrainShadeRequest):
    """Calculate shade blocking factor from trees and horizon obstruction."""
    try:
        shade_factor = TerrainShadeService.shade_blocks(
            request.tree_canopy_pct,
            request.horizon_obstruction_deg
        )
        return TerrainShadeResponse(
            shade_factor=round(shade_factor, 3),
            exposure_hours=None,
            is_premium_locked=False,
        )
    except ValueError as e:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid parameters: {str(e)}"
        )
    except Exception as e:
        logger.exception("[terrain/shade-blocks] failed", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="Unable to calculate shade blocking at this time"
        )

# ==================== Wind Shelter Endpoints ====================

@api_router.post("/wind-shelter/orientation", response_model=WindShelterResponse)
async def recommend_orientation(request: WindShelterRequest):
    """Recommend RV orientation for wind shelter based on local ridges and topography."""
    try:
        ridges = []
        if request.local_ridges:
            for ridge_req in request.local_ridges:
                ridge = Ridge(
                    bearing_deg=ridge_req.bearing_deg,
                    strength=ridge_req.strength,
                    name=ridge_req.name or f"Ridge at {ridge_req.bearing_deg}°"
                )
                ridges.append(ridge)
        advice = WindShelterService.recommend_orientation(
            request.predominant_dir_deg,
            request.gust_mph,
            ridges
        )
        return WindShelterResponse(
            recommended_bearing_deg=advice.recommended_bearing_deg,
            rationale_text=advice.rationale_text,
            risk_level=advice.risk_level,
            shelter_available=advice.shelter_available,
            estimated_wind_reduction_pct=advice.estimated_wind_reduction_pct,
            is_premium_locked=False,
        )
    except ValueError as e:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid parameters: {str(e)}"
        )
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail="Unable to recommend orientation at this time"
        )

# ==================== Road Passability Endpoint (A6) ====================
from road_passability_a6 import score as passability_score

@api_router.post("/road-passability", response_model=RoadPassabilityResponse)
async def get_road_passability(request: RoadPassabilityRequest):
    """Road passability scoring (Task A6)."""
    try:
        res = passability_score(
            precip72h_in=request.precip72hIn,
            slope_pct=request.slopePct,
            min_temp_f=request.minTempF,
            soil=request.soilType,
        )
        return RoadPassabilityResponse(
            score=res.score,
            mud_risk=res.mud_risk,
            ice_risk=res.ice_risk,
            clearance_need=res.clearance_need,
            four_by_four_recommended=res.four_by_four_recommended,
            reasons=res.reasons,
            is_premium_locked=False,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Invalid parameters: {str(e)}")
    except Exception as e:
        raise HTTPException(status_code=500, detail="Unable to compute road passability at this time")

# ==================== Connectivity Endpoints (A7) ====================

@api_router.post("/connectivity/cell-probability", response_model=ConnectivityCellResponse)
async def predict_cell_probability(request: ConnectivityCellRequest):
    """Cellular signal probability prediction (Task A7)."""
    try:
        if request.lat is not None and request.lon is not None:
            res = predict_cell_signal_at_location(
                lat=request.lat,
                lon=request.lon,
                carrier=request.carrier,
            )
        else:
            if request.towerDistanceKm is None or request.terrainObstructionPct is None:
                raise ValueError("Either (lat, lon) or (towerDistanceKm, terrainObstructionPct) must be provided")
            res = cell_bars_probability(
                carrier=request.carrier,
                tower_distance_km=request.towerDistanceKm,
                terrain_obstruction=request.terrainObstructionPct,
            )
        return ConnectivityCellResponse(
            carrier=res.carrier,
            probability=res.probability,
            bar_estimate=res.bar_estimate,
            explanation=res.explanation,
            is_premium_locked=False,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Invalid parameters: {str(e)}")
    except Exception as e:
        raise HTTPException(status_code=500, detail="Unable to compute cell probability at this time")

@api_router.post("/connectivity/starlink-risk", response_model=ConnectivityStarlinkResponse)
async def predict_starlink_risk(request: ConnectivityStarlinkRequest):
    """Starlink obstruction risk prediction (Task A7)."""
    try:
        res = obstruction_risk(
            horizon_south_deg=request.horizonSouthDeg,
            canopy_pct=request.canopyPct,
        )
        return ConnectivityStarlinkResponse(
            risk_level=res.risk_level,
            obstruction_score=res.obstruction_score,
            explanation=res.explanation,
            reasons=res.reasons,
            is_premium_locked=False,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Invalid parameters: {str(e)}")
    except Exception as e:
        raise HTTPException(status_code=500, detail="Unable to compute Starlink risk at this time")

@api_router.post("/casinos/search", response_model=OvernightSearchResponse)
async def search_casinos(request: OvernightSearchRequest):
    """Casino search — Google Places ONLY (no Overpass fallback)."""

    logger.info(
        "Casino search start lat=%.4f lon=%.4f radius_miles=%.2f",
        request.latitude,
        request.longitude,
        request.radius_miles,
    )

    if not GOOGLE_PLACES_API_KEY:
        logger.warning("Casino search skipped: GOOGLE_PLACES_API_KEY not configured")
        return OvernightSearchResponse(
            spots=[],
            is_premium_locked=False,
            ok=True,
            source="google_places_unavailable",
            error="Google Places API not configured."
        )

    cache_key = f"casino:{round(request.latitude, 2)}:{round(request.longitude, 2)}:{round(request.radius_miles / 5) * 5}"
    cached = _cache_get(_casino_places_cache, cache_key)
    if cached is not None:
        logger.info("Casino Places cache hit key=%s", cache_key)
        return OvernightSearchResponse(**cached)

    try:
        google_stops = await _search_casino_google_places(request)
        if google_stops:
            google_stops = _dedupe_and_limit(google_stops)
            result = OvernightSearchResponse(
                spots=google_stops,
                is_premium_locked=False,
                ok=True,
                source="google_places",
            )
            _cache_set(_casino_places_cache, cache_key, result.model_dump(), ttl=CASINO_PLACES_CACHE_TTL)
            return result

        # No results from Places: return empty set with clear message
        logger.info(
            "Casino Places zero results lat=%.4f lon=%.4f radius_miles=%.2f",
            request.latitude,
            request.longitude,
            request.radius_miles,
        )
        return OvernightSearchResponse(
            spots=[],
            is_premium_locked=False,
            ok=True,
            source="google_places",
            error="No casinos found nearby via Google Places."
        )

    except HTTPException as he:
        logger.warning(
            "Casino Google Places failed with HTTP %s: %s lat=%.4f lon=%.4f radius_miles=%.2f",
            he.status_code,
            he.detail,
            request.latitude,
            request.longitude,
            request.radius_miles,
        )
        return OvernightSearchResponse(
            spots=[],
            is_premium_locked=False,
            ok=True,
            source="google_places_error",
            error=he.detail,
        )
    except Exception as exc:
        logger.warning(
            "Casino Google Places exception: %s lat=%.4f lon=%.4f radius_miles=%.2f",
            exc,
            request.latitude,
            request.longitude,
            request.radius_miles,
        )
        return OvernightSearchResponse(
            spots=[],
            is_premium_locked=False,
            ok=True,
            source="google_places_error",
            error="Casino search is temporarily unavailable.",
        )


async def _fetch_shade_from_osm(client: httpx.AsyncClient, lat: float, lon: float) -> float:
    """Estimate shade from OSM tree/forest coverage."""
    try:
        # Query OSM for natural=wood, landuse=forest near location
        bbox_size = 0.005  # ~500m radius
        bbox = f"{lat-bbox_size},{lon-bbox_size},{lat+bbox_size},{lon+bbox_size}"
        
        overpass_query = f"""
        [out:json][timeout:10];
        (
          way["natural"="wood"]({bbox});
          way["landuse"="forest"]({bbox});
          way["natural"="tree_row"]({bbox});
        );
        out geom;
        """
        
        overpass_url = "https://overpass-api.de/api/interpreter"
        resp = await client.post(overpass_url, data={"data": overpass_query}, timeout=15.0)
        
        if resp.status_code != 200:
            logger.warning("Overpass shade lookup failed status=%s", resp.status_code)
            raise HTTPException(status_code=503, detail="Shade lookup temporarily unavailable. Please try again.")
        
        data = resp.json()
        elements = data.get('elements', [])
        
        if len(elements) > 0:
            # If trees/forest found nearby, assume moderate to high shade
            return 0.6
        else:
            # Open area, low shade
            return 0.2
    except Exception as e:
        logger.warning(f"Error fetching shade data: {e}")
        raise HTTPException(status_code=503, detail="Shade lookup failed. Please try again.")


async def _fetch_access_score(client: httpx.AsyncClient, lat: float, lon: float) -> float:
    """Calculate access score based on nearby road types."""
    try:
        # Query OSM for roads near location
        bbox_size = 0.01  # ~1km radius
        bbox = f"{lat-bbox_size},{lon-bbox_size},{lat+bbox_size},{lon+bbox_size}"
        
        overpass_query = f"""
        [out:json][timeout:10];
        (
          way["highway"]({bbox});
        );
        out geom;
        """
        
        overpass_url = "https://overpass-api.de/api/interpreter"
        resp = await client.post(overpass_url, data={"data": overpass_query}, timeout=15.0)
        
        if resp.status_code != 200:
            logger.warning("Overpass access lookup failed status=%s", resp.status_code)
            raise HTTPException(status_code=503, detail="Road access lookup temporarily unavailable. Please try again.")
        
        data = resp.json()
        elements = data.get('elements', [])
        
        if not elements:
            return 0.3  # Poor access
        
        # Score based on best road type found
        road_scores = {
            'motorway': 1.0,
            'trunk': 0.95,
            'primary': 0.9,
            'secondary': 0.85,
            'tertiary': 0.8,
            'unclassified': 0.6,
            'residential': 0.7,
            'service': 0.5,
            'track': 0.4,
            'path': 0.2,
        }
        
        best_score = 0.3
        for element in elements:
            highway_type = element.get('tags', {}).get('highway', '')
            score = road_scores.get(highway_type, 0.5)
            best_score = max(best_score, score)
        
        return best_score
    except Exception as e:
        logger.warning(f"Error fetching access score: {e}")
        raise HTTPException(status_code=503, detail="Road access lookup failed. Please try again.")


async def _fetch_signal_score(lat: float, lon: float) -> float:
    """Estimate cell signal based on distance to populated areas."""
    try:
        # Use the existing cell signal prediction service
        signal_data = await predict_cell_signal_at_location(lat, lon)
        
        if signal_data:
            # Convert bars (0-5) to score (0-1)
            bars = signal_data.get('bars', 2.5)
            return bars / 5.0
        
        return 0.5  # Default medium signal
    except Exception as e:
        logger.warning(f"Error fetching signal score: {e}")
        return 0.5


async def _fetch_passability_score(client: httpx.AsyncClient, lat: float, lon: float) -> float:
    """Get road passability using the existing service."""
    try:
        # Use the road passability service
        service = RoadPassabilityService()
        
        # Get current weather
        point_url = f"https://api.weather.gov/points/{lat},{lon}"
        point_resp = await client.get(point_url, headers=NOAA_HEADERS, timeout=10.0)
        
        if point_resp.status_code != 200:
            return 75.0  # Default good passability
        
        point_data = point_resp.json()
        forecast_url = point_data['properties']['forecastHourly']
        
        forecast_resp = await client.get(forecast_url, headers=NOAA_HEADERS, timeout=10.0)
        if forecast_resp.status_code != 200:
            return 75.0
        
        forecast_data = forecast_resp.json()
        periods = forecast_data['properties']['periods']
        if not periods:
            return 75.0
        
        current = periods[0]
        
        # Extract weather conditions
        temp_f = current.get('temperature', 50)
        precip_prob = current.get('probabilityOfPrecipitation', {}).get('value', 0) or 0
        
        # Simple passability calculation
        # Start with 100, reduce for adverse conditions
        score = 100.0
        
        # Reduce for freezing temps
        if temp_f < 32:
            score -= 20
        
        # Reduce for precipitation
        if precip_prob > 50:
            score -= 15
        elif precip_prob > 20:
            score -= 10
        
        return max(score, 0.0)
    except Exception as e:
        logger.warning(f"Error fetching passability score: {e}")
        return 75.0  # Default


@api_router.post("/campsite-index", response_model=CampsiteIndexResponse)
async def calculate_campsite_index(request: CampsiteIndexRequest):
    """Campsite Index scoring (Task A8)."""
    try:
        factors = SiteFactors(
            wind_gust_mph=request.wind_gust_mph,
            shade_score=request.shade_score,
            slope_pct=request.slope_pct,
            access_score=request.access_score,
            signal_score=request.signal_score,
            road_passability_score=request.road_passability_score,
        )
        result = campsite_score(factors)
        return CampsiteIndexResponse(
            score=result.score,
            breakdown=result.breakdown,
            explanations=result.explanations,
            is_premium_locked=False,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Invalid parameters: {str(e)}")
    except Exception as e:
        raise HTTPException(status_code=500, detail="Unable to compute campsite index at this time")


@api_router.post("/campsite-index/auto", response_model=CampsiteIndexResponse)
async def calculate_campsite_index_auto(request: CampsiteIndexAutoRequest):
    """Campsite Index with automatic data fetching."""
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            wind_gust_mph = await _fetch_wind_data(client, request.latitude, request.longitude)
            slope_pct, shade_score = await _fetch_terrain_data(client, request.latitude, request.longitude)
            access_score = await _fetch_access_score(client, request.latitude, request.longitude)
            signal_score = await _fetch_signal_score(request.latitude, request.longitude)
            road_passability_score = await _fetch_passability_score(client, request.latitude, request.longitude)

        factors = SiteFactors(
            wind_gust_mph=wind_gust_mph,
            shade_score=shade_score,
            slope_pct=slope_pct,
            access_score=access_score,
            signal_score=signal_score,
            road_passability_score=road_passability_score,
        )
        result = campsite_score(factors)
        return CampsiteIndexResponse(
            score=result.score,
            breakdown=result.breakdown,
            explanations=result.explanations,
            is_premium_locked=False,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Invalid parameters: {str(e)}")
    except Exception as e:
        raise HTTPException(status_code=500, detail="Unable to compute campsite index at this time")

# ==================== Claim Log Endpoints (A9) ====================


def _to_claim_hazards(hazards: List[ClaimHazardEventModel]) -> List[ClaimHazardEvent]:
    """Convert Pydantic hazard models to domain dataclasses."""
    return [
        ClaimHazardEvent(
            timestamp=h.timestamp,
            type=h.type,
            severity=h.severity,
            location=(h.location.latitude, h.location.longitude),
            notes=h.notes,
            evidence=h.evidence,
        )
        for h in hazards
    ]


def _to_claim_weather(weather: ClaimWeatherSnapshotModel) -> ClaimWeatherSnapshot:
    """Convert Pydantic weather model to domain dataclass."""
    return ClaimWeatherSnapshot(
        summary=weather.summary,
        source=weather.source,
        time_range=(weather.time_range.start, weather.time_range.end),
        key_metrics=weather.key_metrics,
    )


@api_router.post("/claim-log/build", response_model=ClaimLogResponse)
async def build_claim_log_endpoint(request: ClaimLogRequest):
    """Claim Log builder (Task A9).

    Accepts hazard events and weather snapshot, returns structured ClaimLog JSON.
    """
    try:
        hazards = _to_claim_hazards(request.hazards)
        weather = _to_claim_weather(request.weatherSnapshot)
        claim_log = build_claim_log(route_id=request.routeId, hazards=hazards, weather_snapshot=weather)

        return ClaimLogResponse(
            schema_version=claim_log.schema_version,
            route_id=claim_log.route_id,
            generated_at=claim_log.generated_at,
            hazards=[h.to_dict() for h in claim_log.hazards],
            weather_snapshot=claim_log.weather_snapshot.to_dict(),
            totals=claim_log.totals,
            narrative=claim_log.narrative,
            is_premium_locked=False,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Invalid parameters: {str(e)}")
    except Exception as e:
        raise HTTPException(status_code=500, detail="Unable to build claim log at this time")


class ClaimLogPdfRequest(BaseModel):
    routeId: Optional[str] = None
    hazards: Optional[List[ClaimHazardEventModel]] = None
    weatherSnapshot: Optional[ClaimWeatherSnapshotModel] = None
    claimLog: Optional[Dict[str, Any]] = None
    subscription_id: Optional[str] = None


@api_router.post("/claim-log/pdf")
async def claim_log_pdf_endpoint(request: ClaimLogPdfRequest):
    """Claim Log PDF export (Task A9).

    Accepts either raw inputs (routeId, hazards, weatherSnapshot) or a full ClaimLog JSON.
    Returns a PDF binary.
    """
    try:
        if request.claimLog:
            data = request.claimLog
            hazards_data = data.get("hazards", [])
            hazards = [
                ClaimHazardEvent(
                    timestamp=h.get("timestamp"),
                    type=h.get("type"),
                    severity=h.get("severity"),
                    location=(h.get("location", {}).get("latitude"), h.get("location", {}).get("longitude")),
                    notes=h.get("notes"),
                    evidence=h.get("evidence"),
                )
                for h in hazards_data
            ]
            weather_data = data.get("weather_snapshot", {})
            time_range = weather_data.get("time_range", {})
            weather = ClaimWeatherSnapshot(
                summary=weather_data.get("summary", ""),
                source=weather_data.get("source", ""),
                time_range=(time_range.get("start", ""), time_range.get("end", "")),
                key_metrics=weather_data.get("key_metrics", {}),
            )
            claim_log = build_claim_log(
                route_id=data.get("route_id", ""),
                hazards=hazards,
                weather_snapshot=weather,
                generated_at=data.get("generated_at"),
                schema_version=data.get("schema_version", "1.0"),
            )
        else:
            if not request.routeId or not request.hazards or not request.weatherSnapshot:
                raise ValueError("Either claimLog or routeId/hazards/weatherSnapshot must be provided")
            hazards = _to_claim_hazards(request.hazards)
            weather = _to_claim_weather(request.weatherSnapshot)
            claim_log = build_claim_log(route_id=request.routeId, hazards=hazards, weather_snapshot=weather)

        pdf_bytes = export_claim_log_to_pdf(claim_log)
        return StreamingResponse(BytesIO(pdf_bytes), media_type="application/pdf", headers={
            "Content-Disposition": f"attachment; filename=claim_log_{claim_log.route_id}.pdf"
        })
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Invalid parameters: {str(e)}")
    except Exception as e:
        raise HTTPException(status_code=500, detail="Unable to export claim log PDF at this time")


# ==================== E1: Smart Departure & Hazard Alerts ====================

@api_router.post("/trips/planned", response_model=RegisterPlannedTripResponse)
async def register_planned_trip(request: RegisterPlannedTripRequest):
    """
    Register a planned trip for smart delay evaluation (Task E1 - Pro-only).
    
    Stores route waypoints, planned departure time, and user timezone.
    Backend will evaluate forecast and send smart delay notifications.
    """
    # Premium gating
    require_premium(request.subscription_id, SMART_DELAY_ALERTS)
    
    try:
        # Validate subscription_id
        if not request.subscription_id:
            raise HTTPException(status_code=401, detail="subscription_id required")
        
        # Get user_id from subscription
        sub_doc = await db.subscriptions.find_one({"subscription_id": request.subscription_id})
        if not sub_doc:
            raise HTTPException(status_code=404, detail="Subscription not found")
        user_id = sub_doc.get("user_id")
        
        # Convert waypoint requests to dicts
        waypoints = [
            {"lat": wp.latitude, "lon": wp.longitude, "name": wp.name}
            for wp in request.route_waypoints
        ]
        
        # Register trip
        service = get_notification_service()
        trip_id = service.register_planned_trip(
            user_id=user_id,
            route_waypoints=waypoints,
            planned_departure_local=request.planned_departure_local,
            user_timezone=request.user_timezone,
            destination_name=request.destination_name,
        )
        
        return RegisterPlannedTripResponse(
            trip_id=trip_id,
            registered_at=datetime.now(timedelta(0)),  # UTC
            next_check_at=datetime.now(timedelta(0)),
            is_premium_locked=False,
        )
    
    except ValueError as e:
        logger.error(f"[PREMIUM] Invalid trip request: {e}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"[PREMIUM] Error registering planned trip: {e}")
        raise HTTPException(status_code=500, detail="Failed to register planned trip")


@api_router.post("/push/register", response_model=RegisterPushTokenResponse)
async def register_push_token(request: RegisterPushTokenRequest):
    """
    Register Expo push token for notifications (Task E1 - Pro-only).
    
    Stores the Expo push token so smart delay alerts can be sent to this device.
    """
    # Premium gating
    require_premium(request.subscription_id, SMART_DELAY_ALERTS)
    
    try:
        # Validate subscription_id
        if not request.subscription_id:
            raise HTTPException(status_code=401, detail="subscription_id required")
        
        # Get user_id from subscription
        sub_doc = await db.subscriptions.find_one({"subscription_id": request.subscription_id})
        if not sub_doc:
            raise HTTPException(status_code=404, detail="Subscription not found")
        user_id = sub_doc.get("user_id")
        
        # Validate token format
        if not request.token.startswith("ExponentPushToken["):
            return RegisterPushTokenResponse(
                success=False,
                message="Invalid Expo push token format",
                is_premium_locked=False,
            )
        
        # Register token
        service = get_notification_service()
        service.register_push_token(
            user_id=user_id,
            token=request.token,
            device_id=request.device_id,
        )
        
        logger.info(f"[PREMIUM] Registered push token for user {user_id}")
        return RegisterPushTokenResponse(
            success=True,
            message="Push token registered successfully",
            is_premium_locked=False,
        )
    
    except ValueError as e:
        logger.error(f"[PREMIUM] Invalid push token: {e}")
        return RegisterPushTokenResponse(
            success=False,
            message=str(e),
            is_premium_locked=False,
        )
    except Exception as e:
        logger.error(f"[PREMIUM] Error registering push token: {e}")
        raise HTTPException(status_code=500, detail="Failed to register push token")


@api_router.post("/notifications/check", response_model=CheckNotificationResponse)
async def check_notification(request: CheckNotificationRequest):
    """
    Check if a notification should be sent now (fallback endpoint).
    
    Alternative to server-driven push: client can call this when app opens/foregrounds
    to get immediate notification decision.
    
    Pro-only feature: Task E1
    """
    # Premium gating
    require_premium(request.subscription_id, SMART_DELAY_ALERTS)
    
    try:
        # Validate subscription_id
        if not request.subscription_id:
            raise HTTPException(status_code=401, detail="subscription_id required")
        
        # Get user_id and trip details
        sub_doc = await db.subscriptions.find_one({"subscription_id": request.subscription_id})
        if not sub_doc:
            raise HTTPException(status_code=404, detail="Subscription not found")
        user_id = sub_doc.get("user_id")
        
        # In a real system, would fetch trip, forecast, compute risk, etc.
        # For now, return no notification (client polls periodically)
        return CheckNotificationResponse(
            should_notify=False,
            notification=None,
            is_premium_locked=False,
        )
    
    except Exception as e:
        logger.error(f"[PREMIUM] Error checking notification: {e}")
        raise HTTPException(status_code=500, detail="Failed to check notification")


# ==================== Free Camping Finder Endpoint ====================

def _dedupe_camping_spots(spots: List[CampingSpot], precision: int = 3) -> List[CampingSpot]:
    """Deduplicate camping spots using stable place keys.

    Prefers higher rating/known coverage, then closer distance.
    """

    def _coverage_score(value: Optional[str]) -> int:
        if not value:
            return 0
        lowered = value.lower()
        return 0 if lowered == "unknown" else 1

    def _score(spot: CampingSpot) -> tuple:
        rating = spot.rating or 0
        coverage = _coverage_score(spot.cell_coverage)
        return (rating, coverage)

    def _key_fn(spot: CampingSpot) -> Optional[str]:
        # Prefer a stable key that includes source id when available, otherwise
        # fall back to rounded coordinates + normalized name.
        return _stable_place_key(
            spot.name,
            spot.latitude,
            spot.longitude,
            source_id=spot.source_id,
            precision=precision,
        )

    def _prefer(candidate: CampingSpot, current: CampingSpot) -> bool:
        cand_score = _score(candidate)
        curr_score = _score(current)
        if cand_score != curr_score:
            return cand_score > curr_score
        if candidate.distance_miles != current.distance_miles:
            return candidate.distance_miles < current.distance_miles
        cand_id = (candidate.source_id or "")
        curr_id = (current.source_id or "")
        if cand_id and curr_id and cand_id != curr_id:
            return cand_id < curr_id
        cand_coord = f"{candidate.latitude:.6f},{candidate.longitude:.6f}"
        curr_coord = f"{current.latitude:.6f},{current.longitude:.6f}"
        return cand_coord < curr_coord

    primary = _dedupe_items(spots, _key_fn, _prefer)

    # Secondary proximity-based merge to catch near-duplicate nodes/ways that
    # share the same location but differ slightly in geometry.
    merged: List[CampingSpot] = []
    for spot in primary:
        merged_into_existing = False
        for idx, existing in enumerate(merged):
            if (
                spot.latitude is None
                or spot.longitude is None
                or existing.latitude is None
                or existing.longitude is None
            ):
                continue
            if _haversine_meters(
                spot.latitude,
                spot.longitude,
                existing.latitude,
                existing.longitude,
            ) <= 250:  # within ~0.15 miles
                if _prefer(spot, existing):
                    merged[idx] = spot
                merged_into_existing = True
                break
        if not merged_into_existing:
            merged.append(spot)

    return sorted(merged, key=lambda x: x.distance_miles)

@api_router.post("/free-camping/search", response_model=FreeCampingResponse)
async def search_free_camping(request: FreeCampingRequest):
    """Find free camping spots (BLM, National Forest, etc.) near given coordinates using RIDB API."""
    try:
        RIDB_API_KEY = os.environ.get("RIDB_API_KEY", "")
        if not RIDB_API_KEY:
            raise HTTPException(status_code=503, detail="Camping search unavailable - missing API key")

        url = "https://ridb.recreation.gov/api/v1/facilities"
        params = {
            "apikey": RIDB_API_KEY,
            "latitude": request.latitude,
            "longitude": request.longitude,
            "radius": request.radius_miles,
            "activity": "CAMPING",
            "limit": 50,
            "full": "true"
        }

        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.get(url, params=params)
            response.raise_for_status()
            data = response.json()

        spots = []
        for facility in data.get("RECDATA", []):
            try:
                lat = float(facility.get("FacilityLatitude", 0))
                lon = float(facility.get("FacilityLongitude", 0))
                if lat == 0 and lon == 0:
                    continue

                # Calculate distance
                from math import radians, sin, cos, sqrt, atan2
                R = 3958.8
                lat1, lon1 = radians(request.latitude), radians(request.longitude)
                lat2, lon2 = radians(lat), radians(lon)
                dlat, dlon = lat2 - lat1, lon2 - lon1
                a = sin(dlat/2)**2 + cos(lat1)*cos(lat2)*sin(dlon/2)**2
                distance_miles = round(R * 2 * atan2(sqrt(a), sqrt(1-a)), 1)

                name = facility.get("FacilityName", "Unknown Campground").title()
                description = facility.get("FacilityDescription", "")[:200] if facility.get("FacilityDescription") else ""
                phone = facility.get("FacilityPhone", "")
                website = facility.get("FacilityReservationURL", "") or facility.get("FacilityMapURL", "")
                fee = facility.get("FacilityUseFeeDescription", "")
                is_free = not fee or fee.strip() == "" or "free" in fee.lower() or fee.strip() == "0"
                org_name = facility.get("OrgAbbrevName", "")

                if "BLM" in org_name or "Bureau of Land" in name:
                    camp_type = "BLM"
                elif "National Forest" in name or "NF" in org_name:
                    camp_type = "National Forest"
                elif "National Park" in name:
                    camp_type = "Campground"
                else:
                    camp_type = "Campground"

                amenities = []
                facility_type = facility.get("FacilityTypeDescription", "")
                if "electric" in description.lower():
                    amenities.append("Electric Hookups")
                if "water" in description.lower():
                    amenities.append("Water")
                if "restroom" in description.lower() or "toilet" in description.lower():
                    amenities.append("Restrooms")

                spots.append(CampingSpot(
                    name=name,
                    type=camp_type,
                    distance_miles=distance_miles,
                    latitude=lat,
                    longitude=lon,
                    description=description,
                    amenities=amenities,
                    stay_limit="14 days",
                    cell_coverage="Unknown",
                    access_difficulty="Unknown",
                    elevation_ft=0,
                    rating=0.0,
                    free=is_free,
                    phone=phone if phone else None,
                    website=website if website else None,
                ))
            except Exception:
                continue

        spots.sort(key=lambda x: x.distance_miles)
        spots = spots[:20]
        return FreeCampingResponse(spots=spots, is_premium_locked=False)

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error searching free camping: {e}")
        raise HTTPException(status_code=503, detail="Camping search unavailable right now. Please try again shortly.")


# ==================== Dump Station Finder Endpoint ====================

async def _routecast_google_places_text(query: str, latitude: float, longitude: float, radius_miles: int) -> List[Dict[str, Any]]:
    """Use the existing server-side Google Places credential for business discovery."""
    if not GOOGLE_PLACES_API_KEY:
        raise HTTPException(status_code=503, detail="Google Places is not configured")
    if not (1 <= radius_miles <= 100 and -90 <= latitude <= 90 and -180 <= longitude <= 180):
        raise HTTPException(status_code=422, detail="Invalid search location or radius")
    radius_m = min(50000.0, radius_miles * 1609.344)
    payload = {
        "textQuery": query,
        "locationBias": {"circle": {"center": {"latitude": latitude, "longitude": longitude}, "radius": radius_m}},
        "maxResultCount": 20,
    }
    headers = {
        "X-Goog-Api-Key": GOOGLE_PLACES_API_KEY,
        "X-Goog-FieldMask": "places.id,places.displayName,places.location,places.formattedAddress,places.nationalPhoneNumber,places.websiteUri,places.rating,places.regularOpeningHours",
        "Content-Type": "application/json",
    }
    try:
        async with httpx.AsyncClient(timeout=18.0) as client:
            response = await client.post("https://places.googleapis.com/v1/places:searchText", headers=headers, json=payload)
            response.raise_for_status()
            data = response.json()
            return data.get("places", []) if isinstance(data.get("places", []), list) else []
    except (httpx.HTTPError, ValueError) as exc:
        logger.error("Google Places lookup failed for %s: %s", query, exc)
        raise HTTPException(status_code=503, detail="Google Places search temporarily unavailable") from exc


@api_router.post("/dump-stations/search", response_model=DumpStationResponse)
async def search_dump_stations(request: DumpStationRequest):

    require_premium(request.subscription_id, CAMPSITE_INDEX)
    places = await _routecast_google_places_text("RV dump station sanitary dump", request.latitude, request.longitude, request.radius_miles)
    stations = []
    seen = set()
    for place in places:
        loc = place.get("location") or {}
        lat, lon = loc.get("latitude"), loc.get("longitude")
        if lat is None or lon is None:
            continue
        miles = haversine_miles(request.latitude, request.longitude, lat, lon)
        if miles > request.radius_miles or place.get("id") in seen:
            continue
        seen.add(place.get("id"))
        name = (place.get("displayName") or {}).get("text") or "RV dump station"
        stations.append(DumpStation(name=name, type="RV dump station", distance_miles=round(miles, 1), latitude=lat, longitude=lon, description="Call to verify dump facilities, access, fees, and water availability.", has_potable_water=False, is_free=False, cost="Unknown", hours="Call to verify", restrictions=[], access="unknown", rating=place.get("rating") or 0.0, address=place.get("formattedAddress"), website=place.get("websiteUri"), phone=place.get("nationalPhoneNumber")))
    stations.sort(key=lambda item: item.distance_miles)
    return DumpStationResponse(stations=stations[:20])
    """Find RV dump stations near given coordinates using OpenStreetMap data."""
    require_premium(request.subscription_id, CAMPSITE_INDEX)  # Reuse campsite_index feature
    
    try:
        # Convert miles to meters for Overpass API
        radius_meters = int(request.radius_miles * 1609.34)
        
        # Query OpenStreetMap via Overpass API for dump stations
        overpass_query = f"""
        [out:json][timeout:25];
        (
          node["amenity"="sanitary_dump_station"](around:{radius_meters},{request.latitude},{request.longitude});
          node["sanitary_dump_station"="yes"](around:{radius_meters},{request.latitude},{request.longitude});
          way["amenity"="sanitary_dump_station"](around:{radius_meters},{request.latitude},{request.longitude});
        );
        out center;
        """
        
        try:
            osm_data = await _fetch_overpass_data(overpass_query, "Dump stations")
            if not isinstance(osm_data, dict) or not isinstance(osm_data.get("elements"), list) or osm_data.get("remark"):
                raise ValueError("Invalid or overloaded Overpass response")
        except (OverpassError, ValueError, httpx.HTTPError) as exc:
            logger.warning("Dump station map data unavailable: %s", exc)
            raise HTTPException(
                status_code=503,
                detail="Dump station mapping data unavailable. Please try again later.",
            ) from exc

        stations = []
        seen_coords = set()
        
        for element in osm_data.get("elements", []):
            # Get coordinates
            if element.get("type") == "node":
                lat = element.get("lat")
                lon = element.get("lon")
            elif element.get("type") == "way" and "center" in element:
                lat = element["center"].get("lat")
                lon = element["center"].get("lon")
            else:
                continue
            
            if lat is None or lon is None:
                continue
            
            # Avoid duplicates
            coord_key = (round(lat, 4), round(lon, 4))
            if coord_key in seen_coords:
                continue
            seen_coords.add(coord_key)
            
            # Calculate distance
            distance_miles = haversine_miles(request.latitude, request.longitude, lat, lon)
            if distance_miles > request.radius_miles:
                continue
            
            tags = element.get("tags", {})
            
            # Extract name
            name = tags.get("name", tags.get("operator", "Dump Station"))
            
            # Determine type
            station_type = "Standalone"
            if "rest" in tags.get("highway", "").lower() or "rest area" in name.lower():
                station_type = "Rest Stop"
            elif "gas" in name.lower() or "fuel" in tags.get("amenity", "").lower():
                station_type = "Gas Station"
            elif "park" in tags.get("tourism", "").lower() or "rv park" in name.lower():
                station_type = "RV Park"
            elif tags.get("tourism") == "camp_site":
                station_type = "Campground"
            
            # Check for potable water
            has_water = tags.get("drinking_water") == "yes" or tags.get("water") == "yes"
            
            # Determine if free
            fee = tags.get("fee", "unknown")
            is_free = fee == "no"
            cost = "Free" if is_free else tags.get("charge", "Unknown")
            
            # Hours
            hours = tags.get("opening_hours", "Unknown")
            if hours == "24/7":
                hours = "Open 24 hours"
            
            # Restrictions
            restrictions = []
            if tags.get("access") == "customers":
                restrictions.append("Customers only")
            if tags.get("maxlength"):
                restrictions.append(f"Max length: {tags.get('maxlength')}")
            if tags.get("description") and "restriction" in tags.get("description", "").lower():
                restrictions.append(tags.get("description"))
            
            # Access difficulty
            access = "easy"
            surface = tags.get("surface", "")
            if surface in ["gravel", "dirt"]:
                access = "moderate"
            
            # Description
            description = tags.get("description", f"RV dump station at {name}")
            if has_water:
                description += " Fresh water fill also available."
            
            # Extract contact information
            phone = tags.get("phone") or tags.get("contact:phone")
            website = tags.get("website") or tags.get("contact:website") or tags.get("url")
            
            # Extract address
            address_parts = []
            if tags.get("addr:housenumber") and tags.get("addr:street"):
                address_parts.append(f"{tags.get('addr:housenumber')} {tags.get('addr:street')}")
            elif tags.get("addr:street"):
                address_parts.append(tags.get("addr:street"))
            if tags.get("addr:city"):
                address_parts.append(tags.get("addr:city"))
            if tags.get("addr:state"):
                address_parts.append(tags.get("addr:state"))
            if tags.get("addr:postcode"):
                address_parts.append(tags.get("addr:postcode"))
            address = ", ".join(address_parts) if address_parts else None
            formatted_address = address
            vicinity = tags.get("addr:city") or None
            
            # Rating (default)
            rating = 0.0
            
            stations.append(DumpStation(
                name=name,
                type=station_type,
                distance_miles=round(distance_miles, 1),
                latitude=lat,
                longitude=lon,
                description=description,
                has_potable_water=has_water,
                is_free=is_free,
                cost=cost,
                hours=hours,
                restrictions=restrictions,
                access=access,
                rating=rating,
                address=address,
                website=website,
                phone=phone
            ))
        
        # Sort by distance
        stations.sort(key=lambda x: x.distance_miles)
        
        # Limit to 20 results
        stations = stations[:20]
        
        logger.info(f"Dump station search completed: found {len(stations)} stations from OSM within {request.radius_miles} miles")
        
        return DumpStationResponse(
            stations=stations,
            is_premium_locked=False,
        )
    
    except httpx.HTTPError as e:
        logger.error(f"Overpass API error for dump stations: {e}")
        raise HTTPException(
            status_code=503,
            detail="Dump station data service temporarily unavailable. The mapping service may be experiencing high load. Please try again in a few moments."
        )


# ==================== Casinos Near Me ====================

def _build_address(tags: Dict[str, Any]) -> Optional[str]:
    street = tags.get("addr:street")
    housenumber = tags.get("addr:housenumber")
    city = tags.get("addr:city")
    parts = [
        " ".join([str(housenumber)]).strip() if housenumber else None,
        street,
        city,
    ]
    formatted = ", ".join([p for p in parts if p])
    return formatted or None


class OverpassError(Exception):
    def __init__(self, message: str, attempts: List[Dict[str, Any]]):
        super().__init__(message)
        self.attempts = attempts


async def _fetch_overpass_data(
    overpass_query: str,
    label: str,
    post_fn: Optional[Callable[[str, str], Awaitable[httpx.Response]]] = None,
) -> Dict[str, Any]:
    cache_key = hashlib.sha256(f"{label}:{overpass_query}".encode("utf-8")).hexdigest()
    cached = _cache_get(_overpass_response_cache, cache_key)
    if cached:
        return cached

    # Cache the last good endpoint for 10 minutes
    cache_ttl = timedelta(minutes=10)
    now = datetime.utcnow()
    candidates: List[str] = []
    try:
        if (
            globals().get("_last_good_overpass")
            and globals().get("_last_good_overpass_ts")
            and now - globals()["_last_good_overpass_ts"] < cache_ttl
        ):
            candidates.append(globals()["_last_good_overpass"])
    except Exception:
        pass

    for url in OVERPASS_URLS:
        if url not in candidates:
            candidates.append(url)

    timeout = httpx.Timeout(20.0, connect=5.0)
    last_error: Optional[Exception] = None
    attempts: List[Dict[str, Any]] = []
    max_attempts = 3
    backoff = 0.6
    attempt_count = 0

    async def _post(url: str):
        async with httpx.AsyncClient(timeout=timeout) as client:
            return await client.post(url, data=overpass_query)

    for url in candidates:
        if attempt_count >= max_attempts:
            break
        try:
            resp = await (_post(url) if post_fn is None else post_fn(url, overpass_query))
            status = resp.status_code
            if status == 429 or status >= 500:
                raise httpx.HTTPStatusError("Overpass returned error", request=resp.request, response=resp)
            resp.raise_for_status()
            data = resp.json()
            globals()["_last_good_overpass"] = url
            globals()["_last_good_overpass_ts"] = now
            _cache_set(_overpass_response_cache, cache_key, data, ttl=OVERPASS_CACHE_TTL_SECONDS)
            return data
        except Exception as exc:  # noqa: BLE001
            attempt_count += 1
            attempts.append({"url": url, "error": str(exc)})
            last_error = exc
            logger.warning("%s - Overpass instance %s failed: %s", label, url, exc)
            if attempt_count < max_attempts:
                delay = min(3.0, backoff + random.uniform(0.0, 0.3))
                await asyncio.sleep(delay)
                backoff = min(backoff * 2, 3.5)
            continue

    raise OverpassError("All Overpass instances failed", attempts) from last_error


GENERIC_PLACEHOLDERS = {"store", "shop", "supermarket", "restaurant", "casino", "location"}


def _normalize_for_dedupe(name: Optional[str]) -> Optional[str]:
    if not name:
        return None
    lowered = name.lower()
    lowered = re.sub(r"\bnear\s*\([^\)]*\)", "", lowered)
    normalized = re.sub(r"[^a-z0-9]+", " ", lowered).strip()
    return normalized or None


def _stable_place_key(
    name: Optional[str],
    latitude: Optional[float],
    longitude: Optional[float],
    *,
    place_id: Optional[Any] = None,
    source_id: Optional[Any] = None,
    precision: int = 4,
) -> Optional[str]:
    """Compute a stable dedupe key for places.

    Priority:
    1) explicit id/place_id/source_id
    2) normalized name + rounded coords
    3) coords only
    4) normalized name only
    """

    if place_id is not None:
        return str(place_id)
    if source_id is not None:
        return str(source_id)

    norm = _normalize_for_dedupe(name)
    coord = None
    if latitude is not None and longitude is not None:
        coord = f"{round(latitude, precision):.{precision}f},{round(longitude, precision):.{precision}f}"

    if norm and coord:
        return f"{norm}:{coord}"
    if coord:
        return f"coord:{coord}"
    if norm:
        return f"name:{norm}"
    return None


def _dedupe_places(items: List[T], key_fn: Callable[[T], Optional[str]], prefer_fn: Callable[[T, T], bool]) -> List[T]:
    return _dedupe_items(items, key_fn, prefer_fn)


T = TypeVar("T")


def _dedupe_items(
    items: List[T],
    key_fn: Callable[[T], Optional[str]],
    prefer_fn: Callable[[T, T], bool],
) -> List[T]:
    deduped: Dict[str, T] = {}
    for item in items:
        key = key_fn(item) or f"anon-{len(deduped)}"
        existing = deduped.get(key)
        if existing is None or prefer_fn(item, existing):
            deduped[key] = item
    return list(deduped.values())


def _haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    # Basic haversine for short distances; adequate for ~200 m merge window
    radius_m = 6371000.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return radius_m * c


def _normalize_name(tags: Dict[str, str], category: str, lat: float, lon: float) -> str:
    candidates = [
        tags.get("name"),
        tags.get("brand"),
        tags.get("operator"),
        tags.get("official_name"),
        tags.get("alt_name"),
    ]
    for candidate in candidates:
        if not candidate:
            continue
        lowered = candidate.strip().lower()
        if lowered not in GENERIC_PLACEHOLDERS:
            return candidate.strip()
    # If everything is generic, fall back to category-based label
    return f"{category} near ({round(lat, 3)}, {round(lon, 3)})"


def _compose_label(name: str, category: str, tags: Dict[str, str]) -> str:
    brand = tags.get("brand") or tags.get("operator")
    if brand:
        if brand.lower() in name.lower():
            return name
        return f"{brand} — {name}"
    return f"{category} — {name}" if category.lower() not in name.lower() else name


def _build_stop(element: Dict[str, Any], request: OvernightSearchRequest, category: str, default_notes: str) -> Optional[OvernightStop]:
    if element.get("type") == "node":
        lat = element.get("lat")
        lon = element.get("lon")
    elif element.get("type") == "way" and "center" in element:
        lat = element["center"].get("lat")
        lon = element["center"].get("lon")
    else:
        return None

    if lat is None or lon is None:
        return None

    distance_miles = math.sqrt((lat - request.latitude) ** 2 + (lon - request.longitude) ** 2) * 69.0
    tags = element.get("tags", {})
    name = _normalize_name(tags, category, lat, lon)
    label = _compose_label(name, category, tags)
    phone = tags.get("phone") or tags.get("contact:phone")
    website = tags.get("website") or tags.get("contact:website") or tags.get("url")
    hours = tags.get("opening_hours")
    address = _build_address(tags)

    # If the name is generic ("casino" or "casino near (...)"), prefer a
    # human-friendly address instead so the UI doesn't show only "Casino".
    if name and name.lower() in GENERIC_PLACEHOLDERS and address:
        name = address
        label = address
    elif name and name.lower().startswith(f"{category.lower()} near") and address:
        name = address
        label = address
    notes = tags.get("description") or default_notes

    return OvernightStop(
        name=name,
        category=category,
        label=label,
        distance_miles=round(distance_miles, 1),
        latitude=lat,
        longitude=lon,
        osm_id=element.get("id"),
        address=address,
        phone=phone,
        website=website,
        hours=hours,
        notes=notes,
    )


def _dedupe_and_limit(stops: List[OvernightStop], limit: int = 25) -> List[OvernightStop]:
    def _score(stop: OvernightStop) -> int:
        score = 0
        if stop.name and stop.name.lower() not in GENERIC_PLACEHOLDERS:
            score += 2
        if stop.address:
            score += 1
        if stop.phone or stop.website:
            score += 1
        return score

    def _key_fn(stop: OvernightStop) -> Optional[str]:
        return _stable_place_key(
            stop.name,
            stop.latitude,
            stop.longitude,
            place_id=stop.osm_id,
            precision=4,
        )

    def _prefer(candidate: OvernightStop, current: OvernightStop) -> bool:
        cand_score = _score(candidate)
        curr_score = _score(current)
        if cand_score != curr_score:
            return cand_score > curr_score
        if candidate.distance_miles != current.distance_miles:
            return candidate.distance_miles < current.distance_miles
        cand_len = len(candidate.name or "")
        curr_len = len(current.name or "")
        return cand_len > curr_len

    primary = _dedupe_items(stops, _key_fn, _prefer)

    # Secondary proximity merge to collapse node/way duplicates that share the
    # same location but different OSM ids.
    merged: List[OvernightStop] = []
    for stop in primary:
        merged_into_existing = False
        for idx, existing in enumerate(merged):
            if (
                stop.latitude is None
                or stop.longitude is None
                or existing.latitude is None
                or existing.longitude is None
            ):
                continue
            if _haversine_meters(
                stop.latitude,
                stop.longitude,
                existing.latitude,
                existing.longitude,
            ) <= 200:  # ~0.12 miles
                if _prefer(stop, existing):
                    merged[idx] = stop
                merged_into_existing = True
                break
        if not merged_into_existing:
            merged.append(stop)

    deduped_sorted = sorted(merged, key=lambda x: x.distance_miles)
    return deduped_sorted[:limit]


def _empty_overpass_response(source: str = "overpass_unavailable") -> OvernightSearchResponse:
    return OvernightSearchResponse(spots=[], is_premium_locked=False, ok=True, source=source, error="overpass_unavailable")


async def _fetch_overpass_first_success(
    overpass_query: str,
    label: str,
    urls: List[str],
    *,
    overall_timeout: float = 10.0,
    per_timeout: float = 3.5,
    request_id: str = "",
) -> Dict[str, Any]:
    """Race multiple Overpass instances and return first successful payload.

    Logs per-instance failures with elapsed time and request id. Cancels pending
    tasks once a winner is found or overall timeout expires.
    """

    started = time.time()
    request_id = request_id or uuid.uuid4().hex[:8]
    errors: List[str] = []

    async def fetch(url: str):
        t0 = time.time()
        try:
            timeout = httpx.Timeout(per_timeout, connect=min(per_timeout / 2, 2.0))
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(url, data=overpass_query)
            resp.raise_for_status()
            elapsed_ms = int((time.time() - t0) * 1000)
            logger.info("[%s][%s] overpass success url=%s elapsed_ms=%d", label, request_id, url, elapsed_ms)
            return {"url": url, "data": resp.json(), "elapsed_ms": elapsed_ms}
        except Exception as exc:  # noqa: BLE001
            elapsed_ms = int((time.time() - t0) * 1000)
            msg = f"[{label}][{request_id}] overpass failed url={url} elapsed_ms={elapsed_ms} err={exc}"
            errors.append(msg)
            logger.warning(msg)
            raise

    tasks = [asyncio.create_task(fetch(url)) for url in urls]
    pending: set = set(tasks)
    winner_data = None

    try:
        done, pending = await asyncio.wait(tasks, timeout=overall_timeout, return_when=asyncio.FIRST_COMPLETED)
        if not done:
            raise asyncio.TimeoutError(f"{label} overpass timeout after {overall_timeout}s")

        winner_data = None
        last_exc: Optional[BaseException] = None
        for task in done:
            if task.cancelled():
                continue
            exc = task.exception()
            if exc is None:
                winner_data = task.result()
                break
            last_exc = exc

        if winner_data is None:
            raise last_exc or Exception("All Overpass instances failed")

        total_ms = int((time.time() - started) * 1000)
        logger.info(
            "[%s][%s] overpass selected url=%s total_ms=%d",
            label,
            request_id,
            winner_data.get("url"),
            total_ms,
        )
        return winner_data["data"]
    finally:
        for task in pending:
            task.cancel()
            with contextlib.suppress(Exception):
                await task
        if errors and winner_data is None:
            logger.warning("[%s][%s] overpass all failed: %s", label, request_id, "; ".join(errors))


async def _search_walmart_google_places(request: OvernightSearchRequest) -> List[OvernightStop]:
    """Search Walmart locations via Google Places Nearby Search (v1)."""
    if not GOOGLE_PLACES_API_KEY:
        logger.error("GOOGLE_PLACES_API_KEY missing for Walmart search")
        raise HTTPException(status_code=503, detail="Walmart search unavailable: missing GOOGLE_PLACES_API_KEY")

    radius_meters = min(50000.0, float(request.radius_miles * 1609.34))
    url = "https://places.googleapis.com/v1/places:searchNearby"
    body = {
        "textQuery": "Walmart",
        "locationBias": {
            "circle": {
                "center": {"latitude": request.latitude, "longitude": request.longitude},
                "radius": float(radius_meters),
            }
        },
        "maxResultCount": 20,
    }
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_PLACES_API_KEY,
        "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.location,places.nationalPhoneNumber,places.websiteUri,places.regularOpeningHours",
    }
    # Use Text Search endpoint for Walmart-specific results
    url = "https://places.googleapis.com/v1/places:searchText"

    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post(url, headers=headers, json=body)
            resp.raise_for_status()
            payload = resp.json()
    except httpx.HTTPStatusError as exc:
        detail = getattr(exc.response, "text", "")[:200]
        logger.warning("Walmart Google Places status error %s body=%s", exc.response.status_code, detail)
        raise HTTPException(status_code=503, detail="Walmart search service error")
    except Exception as exc:  # noqa: BLE001
        logger.warning("Walmart Google Places request failed: %s", exc)
        raise HTTPException(status_code=503, detail="Walmart search temporarily unavailable")

    places = payload.get("places", []) or []
    stops: List[OvernightStop] = []

    for place in places:
        loc = place.get("location") or {}
        lat = loc.get("latitude")
        lon = loc.get("longitude")
        if lat is None or lon is None:
            continue

        distance_miles = _haversine_meters(request.latitude, request.longitude, lat, lon) * 0.000621371
        display_name = (place.get("displayName") or {}).get("text") or "Walmart"

        # Filter: only include results that are actually Walmart locations
        if "walmart" not in display_name.lower():
            continue
        address = place.get("formattedAddress")
        phone = place.get("nationalPhoneNumber")
        website = place.get("websiteUri")
        hours_desc = place.get("regularOpeningHours", {}).get("weekdayDescriptions")
        hours = "; ".join(hours_desc) if hours_desc else None

        stops.append(
            OvernightStop(
                name=display_name,
                category="Walmart",
                label=display_name,
                distance_miles=distance_miles,
                latitude=lat,
                longitude=lon,
                address=address,
                phone=phone,
                website=website,
                hours=hours,
                notes="Free overnight RV stays welcome. Call ahead to confirm with store manager.",
            )
        )

    stops = [s for s in stops if s.distance_miles <= request.radius_miles]
    stops = [s for s in stops if s.distance_miles <= request.radius_miles]
    stops.sort(key=lambda x: x.distance_miles)
    return stops


async def _search_cracker_barrel_google_places(request: OvernightSearchRequest) -> List[OvernightStop]:
    """Search Cracker Barrel via Google Places Text Search."""
    if not GOOGLE_PLACES_API_KEY:
        logger.error("GOOGLE_PLACES_API_KEY missing for Cracker Barrel search")
        raise HTTPException(status_code=503, detail="Cracker Barrel search unavailable: missing GOOGLE_PLACES_API_KEY")

    radius_meters = min(50000.0, float(request.radius_miles * 1609.34))
    url = "https://places.googleapis.com/v1/places:searchText"
    body = {
        "textQuery": "Cracker Barrel",
        "locationBias": {
            "circle": {
                "center": {"latitude": request.latitude, "longitude": request.longitude},
                "radius": float(radius_meters),
            }
        },
        "maxResultCount": 20,
        "rankPreference": "DISTANCE",
        "languageCode": "en",
    }
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_PLACES_API_KEY,
        "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location,places.nationalPhoneNumber,places.websiteUri,places.regularOpeningHours",
    }

    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post(url, headers=headers, json=body)
            resp.raise_for_status()
            payload = resp.json()
    except httpx.HTTPStatusError as exc:
        detail = getattr(exc.response, "text", "")[:200]
        logger.warning("Cracker Barrel Google Places status error %s body=%s", exc.response.status_code, detail)
        raise HTTPException(status_code=503, detail="Cracker Barrel search service error")
    except Exception as exc:  # noqa: BLE001
        logger.warning("Cracker Barrel Google Places request failed: %s", exc)
        raise HTTPException(status_code=503, detail="Cracker Barrel search temporarily unavailable")

    places = payload.get("places", []) or []
    stops: List[OvernightStop] = []

    for place in places:
        loc = place.get("location") or {}
        lat = loc.get("latitude")
        lon = loc.get("longitude")
        if lat is None or lon is None:
            continue

        distance_miles = _haversine_meters(request.latitude, request.longitude, lat, lon) * 0.000621371
        display_name = (place.get("displayName") or {}).get("text") or "Cracker Barrel"
        address = place.get("formattedAddress")
        phone = place.get("nationalPhoneNumber")
        website = place.get("websiteUri")
        hours_desc = place.get("regularOpeningHours", {}).get("weekdayDescriptions")
        hours = "; ".join(hours_desc) if hours_desc else None

        stops.append(
            OvernightStop(
                name=display_name,
                category="Cracker Barrel",
                label=display_name,
                distance_miles=distance_miles,
                latitude=lat,
                longitude=lon,
                address=address,
                phone=phone,
                website=website,
                hours=hours,
                osm_id=place.get("id"),
                notes="RV overnight parking welcome. Call ahead to confirm with manager.",
            )
        )

    stops.sort(key=lambda x: x.distance_miles)
    return stops


async def _search_boondockers_google_places(
    request: OvernightSearchRequest,
    *,
    fetch_page_fn: Optional[Callable[[Optional[str]], Awaitable[Tuple[int, Dict[str, Any]]]]] = None,
    sleep_fn: Optional[Callable[[float], Awaitable[None]]] = None,
) -> Tuple[List[OvernightStop], Dict[str, Any]]:
    """Search for boondocking-friendly spots via Google Places Nearby Search with strong dedupe/pagination.

    - Deduplicates strictly by place_id across all pages.
    - Retries next_page_token fetches with backoff to avoid premature ZERO_RESULTS.
    - Returns structured debug info on errors or empty results.
    """

    sleep_fn = sleep_fn or asyncio.sleep
    debug: Dict[str, Any] = {
        "provider": "google_places",
        "pages": [],
        "status": None,
        "reason": None,
        "request_params": {
            "lat": request.latitude,
            "lon": request.longitude,
            "radius_miles": request.radius_miles,
        },
    }

    if not GOOGLE_PLACES_API_KEY and fetch_page_fn is None:
        logger.warning("GOOGLE_PLACES_API_KEY missing for live Google Places call; returning debug-only response")
        debug.update({"status": "MISSING_API_KEY", "reason": "GOOGLE_PLACES_API_KEY not set"})
        return [], debug

    radius_meters = min(50000.0, float(request.radius_miles * 1609.34))
    url = "https://places.googleapis.com/v1/places:searchNearby"
    base_body = {
        "locationRestriction": {
            "circle": {
                "center": {"latitude": request.latitude, "longitude": request.longitude},
                "radius": float(radius_meters),
            }
        },
        "includedTypes": ["campground", "rv_park"],
        "maxResultCount": 20,
        "rankPreference": "DISTANCE",
        "languageCode": "en",
    }
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_PLACES_API_KEY,
        "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location,places.nationalPhoneNumber,places.websiteUri,places.regularOpeningHours",
    }

    async def _default_fetch(page_token: Optional[str]) -> Tuple[int, Dict[str, Any]]:
        body: Dict[str, Any] = {"pageToken": page_token} if page_token else base_body
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post(url, headers=headers, json=body)
        try:
            payload = resp.json()
        except Exception:  # noqa: BLE001
            payload = {"error": {"status": "BAD_JSON", "message": resp.text[:200]}}
        return resp.status_code, payload

    fetch_page = fetch_page_fn or _default_fetch

    seen_place_ids: Set[str] = set()
    spots: List[OvernightStop] = []
    page_token: Optional[str] = None
    pages_fetched = 0
    max_pages = 3
    token_retry_limit = 3

    while pages_fetched < max_pages:
        token_attempt = 0
        while True:
            if page_token:
                await sleep_fn(1.2 * max(1, token_attempt + 1))

            status_code, payload = await fetch_page(page_token)
            google_status = payload.get("status") or payload.get("error", {}).get("status") or "OK"
            error_message = payload.get("error", {}).get("message")

            debug["pages"].append(
                {
                    "page": pages_fetched + 1,
                    "page_token": page_token,
                    "http_status": status_code,
                    "google_status": google_status,
                    "count": len(payload.get("places") or []),
                    "error_message": error_message,
                }
            )

            token_not_ready = page_token is not None and google_status in {"INVALID_ARGUMENT", "FAILED_PRECONDITION"}
            if token_not_ready and token_attempt < token_retry_limit:
                token_attempt += 1
                continue

            if status_code >= 400:
                debug.update(
                    {
                        "status": google_status or f"HTTP_{status_code}",
                        "reason": error_message or f"HTTP_{status_code}",
                        "http_status": status_code,
                    }
                )
                logger.warning(
                    "[Boondockers][GooglePlaces] status_error code=%s gstatus=%s msg=%s",
                    status_code,
                    google_status,
                    error_message,
                )
                return [], debug

            places = payload.get("places") or []
            for place in places:
                place_id = place.get("id")
                if not place_id or place_id in seen_place_ids:
                    continue
                seen_place_ids.add(place_id)

                loc = place.get("location") or {}
                lat = loc.get("latitude")
                lon = loc.get("longitude")
                if lat is None or lon is None:
                    continue

                distance_miles = _haversine_meters(request.latitude, request.longitude, lat, lon) * 0.000621371
                display_name = (place.get("displayName") or {}).get("text") or "Boondocking"
                address = place.get("formattedAddress")
                phone = place.get("nationalPhoneNumber")
                website = place.get("websiteUri")
                hours_desc = place.get("regularOpeningHours", {}).get("weekdayDescriptions")
                hours = "; ".join(hours_desc) if hours_desc else None

                spots.append(
                    OvernightStop(
                        name=display_name,
                        category="Boondockers",
                        label=display_name,
                        distance_miles=distance_miles,
                        latitude=lat,
                        longitude=lon,
                        address=address,
                        phone=phone,
                        website=website,
                        hours=hours,
                        osm_id=f"google:{place_id}",
                        notes="Free or low-cost camping; verify onsite policies.",
                    )
                )

            pages_fetched += 1
            page_token = payload.get("nextPageToken") if payload.get("nextPageToken") else None
            break

        if not page_token:
            break

    debug.update(
        {
            "status": debug.get("status") or ("OK" if spots else "ZERO_RESULTS"),
            "reason": debug.get("reason") or ("No places returned" if not spots else None),
            "unique_place_ids": len(seen_place_ids),
        }
    )

    return spots, debug


async def _search_casino_google_places(request: OvernightSearchRequest) -> List[OvernightStop]:
    """Search casinos via Google Places Nearby Search (Places API v1).

    Returns real casino names, addresses, ratings and open_now status.
    Falls back to empty list on quota / billing errors so Overpass can take over.
    """
    request_id = uuid.uuid4().hex[:8]
    logger.info(
        "Casino Places request id=%s lat=%.4f lon=%.4f radius_miles=%.2f",
        request_id,
        request.latitude,
        request.longitude,
        request.radius_miles,
    )
    radius_meters = min(float(request.radius_miles * 1609.34), 50000.0)
    url = "https://places.googleapis.com/v1/places:searchText"
    body = {
        "textQuery": "casino",
        "maxResultCount": 20,
        "locationBias": {
            "circle": {
                "center": {"latitude": request.latitude, "longitude": request.longitude},
                "radius": float(radius_meters),
            }
        },
    }
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_PLACES_API_KEY,
        "X-Goog-FieldMask": (
            "places.id,places.displayName,places.formattedAddress,places.location,"
            "places.nationalPhoneNumber,places.websiteUri,places.regularOpeningHours,"
            "places.currentOpeningHours,places.rating,places.userRatingCount"
        ),
    }

    logger.info(
        "Casino Places request body id=%s body=%s",
        request_id,
        body,
    )

    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post(url, headers=headers, json=body)
        logger.info(
            "Casino Places response status=%s id=%s", resp.status_code, request_id
        )
        logger.info("Casino Places raw response id=%s body=%s", request_id, resp.text)
    except Exception as exc:
        logger.warning("Casino Google Places request failed id=%s error=%s", request_id, exc)
        raise HTTPException(status_code=503, detail="Casino search temporarily unavailable")

    # Quota / billing errors – log with detail so ops can react; return 503
    if resp.status_code in (403, 429):
        body_text = resp.text[:300]
        logger.error(
            "Casino Google Places quota/billing error status=%s id=%s body=%s",
            resp.status_code,
            request_id,
            body_text,
        )
        raise HTTPException(
            status_code=503,
            detail=(
                "Casino search quota exceeded – please try again later."
                if resp.status_code == 429
                else "Casino search is not available (API billing error). Contact support."
            ),
        )
    if resp.status_code >= 400:
        logger.warning(
            "Casino Google Places HTTP error %s id=%s body=%s",
            resp.status_code,
            request_id,
            resp.text[:200],
        )
        raise HTTPException(status_code=503, detail="Casino search service error")

    try:
        payload = resp.json()
    except Exception:
        logger.warning(
            "Casino Google Places bad JSON id=%s body=%s",
            request_id,
            resp.text[:200],
        )
        raise HTTPException(status_code=503, detail="Casino search service error")

    google_status = payload.get("status") or (payload.get("error") or {}).get("status")
    error_message = (payload.get("error") or {}).get("message")
    logger.info(
        "Casino Places payload id=%s gstatus=%s error=%s places=%s",
        request_id,
        google_status or "OK",
        error_message,
        len(payload.get("places") or []),
    )

    places = payload.get("places") or []
    stops: List[OvernightStop] = []

    for place in places:
        loc = place.get("location") or {}
        lat = loc.get("latitude")
        lon = loc.get("longitude")
        if lat is None or lon is None:
            continue

        display_name_text = (place.get("displayName") or {}).get("text") or ""
        if "casino" not in display_name_text.lower():
            continue

        distance_miles = _haversine_meters(request.latitude, request.longitude, lat, lon) * 0.000621371
        display_name = display_name_text or "Casino"
        address = place.get("formattedAddress")
        phone = place.get("nationalPhoneNumber")
        website = place.get("websiteUri")
        place_id = place.get("id")

        # Prefer currentOpeningHours (live) over regularOpeningHours
        cur_hours = place.get("currentOpeningHours") or {}
        reg_hours = place.get("regularOpeningHours") or {}
        open_now: Optional[bool] = cur_hours.get("openNow") if "openNow" in cur_hours else reg_hours.get("openNow")
        hours_desc = cur_hours.get("weekdayDescriptions") or reg_hours.get("weekdayDescriptions")
        hours = "; ".join(hours_desc) if hours_desc else None

        rating: Optional[float] = place.get("rating")
        user_ratings_total: Optional[int] = place.get("userRatingCount")

        stops.append(
            OvernightStop(
                name=display_name,
                category="Casino",
                label=display_name,
                distance_miles=round(distance_miles, 1),
                latitude=lat,
                longitude=lon,
                address=address,
                phone=phone,
                website=website,
                hours=hours,
                osm_id=f"google:{place_id}" if place_id else None,
                place_id=place_id,
                rating=rating,
                user_ratings_total=user_ratings_total,
                open_now=open_now,
                notes="Free overnight RV parking welcome at many casino locations. Call ahead to confirm.",
            )
        )

    stops = [s for s in stops if s.distance_miles <= request.radius_miles]
    stops.sort(key=lambda x: x.distance_miles)
    logger.info(
        "Casino Google Places ok id=%s lat=%.3f lon=%.3f radius_mi=%s results=%d",
        request_id,
        request.latitude,
        request.longitude,
        request.radius_miles,
        len(stops),
    )
    return stops


@api_router.post("/casinos/search", response_model=OvernightSearchResponse)
async def search_casinos(request: OvernightSearchRequest):
    # ── 1. Try Google Places (real names, rating, open_now) ──────────────────
    if GOOGLE_PLACES_API_KEY:
        cache_key = f"casino:{round(request.latitude, 2)}:{round(request.longitude, 2)}:{round(request.radius_miles / 5) * 5}"
        cached = _cache_get(_casino_places_cache, cache_key)
        if cached is not None:
            logger.info("Casino Places cache hit key=%s", cache_key)
            return OvernightSearchResponse(**cached)

        try:
            google_stops = await _search_casino_google_places(request)
            if google_stops:
                google_stops = _dedupe_and_limit(google_stops)
                result = OvernightSearchResponse(
                    spots=google_stops,
                    is_premium_locked=False,
                    ok=True,
                    source="google_places",
                )
                _cache_set(_casino_places_cache, cache_key, result.model_dump(), ttl=CASINO_PLACES_CACHE_TTL)
                return result
        except HTTPException as he:
            logger.warning("Casino Google Places failed with HTTP %s: %s", he.status_code, he.detail)
        except Exception as exc:
            logger.warning("Casino Google Places exception: %s", exc)

    # ── 2. Fall back to Overpass ──────────────────────────────────────────────
    try:
        radius_meters = int(request.radius_miles * 1609.34)
        overpass_query = f"""
        [out:json][timeout:25];
        (
          node["amenity"="casino"](around:{radius_meters},{request.latitude},{request.longitude});
          way["amenity"="casino"](around:{radius_meters},{request.latitude},{request.longitude});
                    node["leisure"="casino"](around:{radius_meters},{request.latitude},{request.longitude});
                    way["leisure"="casino"](around:{radius_meters},{request.latitude},{request.longitude});
        );
        out body;
        >;
        out skel qt;
        """

        osm_data = await _fetch_overpass_data(overpass_query, "Casinos")

        stops: List[OvernightStop] = []
        for element in osm_data.get("elements", []):
            stop = _build_stop(element, request, "Casino", "Free overnight RV parking welcome.")
            if stop:
                stop.osm_id = None
                stops.append(stop)

        def _casino_score(stop: OvernightStop) -> int:
            score = 0
            if stop.name and stop.name.lower() not in GENERIC_PLACEHOLDERS:
                score += 2
            if stop.address:
                score += 1
            if stop.phone or stop.website:
                score += 1
            return score

        def _casino_key(stop: OvernightStop) -> Optional[str]:
            return _stable_place_key(stop.name, stop.latitude, stop.longitude, place_id=None, source_id=None, precision=3)

        def _prefer_casino(cand: OvernightStop, curr: OvernightStop) -> bool:
            c_score = _casino_score(cand)
            o_score = _casino_score(curr)
            if c_score != o_score:
                return c_score > o_score
            if cand.distance_miles != curr.distance_miles:
                return cand.distance_miles < curr.distance_miles
            return len(cand.name or "") > len(curr.name or "")

        primary = _dedupe_places(stops, _casino_key, _prefer_casino)

        merged: List[OvernightStop] = []
        for stop in primary:
            merged_into_existing = False
            for idx, existing in enumerate(merged):
                if _haversine_meters(stop.latitude, stop.longitude, existing.latitude, existing.longitude) <= 250:
                    if _prefer_casino(stop, existing):
                        merged[idx] = stop
                    merged_into_existing = True
                    break
            if not merged_into_existing:
                merged.append(stop)

        stops = sorted(merged, key=lambda x: x.distance_miles)
        return OvernightSearchResponse(
            spots=_dedupe_and_limit(stops),
            is_premium_locked=False,
            ok=True,
            source="overpass",
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("Casino search using Overpass failed: %s", exc)
        return _empty_overpass_response()


# ==================== Walmart Overnight Parking ====================

@api_router.post("/walmart-parking/search", response_model=OvernightSearchResponse)
async def search_walmart_parking(request: OvernightSearchRequest):
    try:
        logger.info(
            "Walmart search start",
            extra={
                "lat": request.latitude,
                "lon": request.longitude,
                "radius_miles": request.radius_miles,
                "source": "google_places",
            },
        )

        stops = await _search_walmart_google_places(request)
        logger.info(
            "Walmart search complete",
            extra={
                "count": len(stops),
                "radius_miles": request.radius_miles,
                "source": "google_places",
            },
        )
        return OvernightSearchResponse(
            spots=_dedupe_and_limit(stops),
            is_premium_locked=False,
            ok=True,
            source="google_places",
        )
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Walmart search failed",
            exc_info=exc,
            extra={
                "lat": request.latitude,
                "lon": request.longitude,
                "radius_miles": request.radius_miles,
                "source": "google_places",
            },
        )
        raise HTTPException(status_code=503, detail="Walmart search temporarily unavailable")


# Alias to support /api/walmart/search
@api_router.post("/walmart/search", response_model=OvernightSearchResponse)
async def search_walmart(request: OvernightSearchRequest):
    return await search_walmart_parking(request)


# ==================== Cracker Barrel Overnight ====================

_last_cracker_barrel_cache: Dict[str, Any] = {"ts": 0.0, "spots": []}

@api_router.post("/cracker-barrel/search", response_model=OvernightSearchResponse)
async def search_cracker_barrel(request: OvernightSearchRequest):
    request_id = uuid.uuid4().hex[:8]
    started = time.time()

    try:
        stops = await _search_cracker_barrel_google_places(request)
        source = "google_places"
    except HTTPException:
        logger.info("[CrackerBarrel][%s] falling back to Overpass", request_id)
        radius_meters = int(request.radius_miles * 1609.34)
        overpass_query = f"""
        [out:json][timeout:10];
        (
                    node["amenity"="restaurant"]["name"~"Cracker Barrel",i](around:{radius_meters},{request.latitude},{request.longitude});
                    way["amenity"="restaurant"]["name"~"Cracker Barrel",i](around:{radius_meters},{request.latitude},{request.longitude});
                    node["brand"~"Cracker Barrel",i](around:{radius_meters},{request.latitude},{request.longitude});
                    way["brand"~"Cracker Barrel",i](around:{radius_meters},{request.latitude},{request.longitude});
        );
        out body;
        >;
        out skel qt;
        """
        try:
            osm_data = await _fetch_overpass_first_success(
                overpass_query,
                "CrackerBarrel",
                [
                    "https://overpass-api.de/api/interpreter",
                    "https://lz4.overpass-api.de/api/interpreter",
                    "https://z.overpass-api.de/api/interpreter",
                ],
                overall_timeout=9.0,
                per_timeout=3.5,
                request_id=request_id,
            )
            stops = []
            for element in osm_data.get("elements", []):
                stop = _build_stop(
                    element,
                    request,
                    "Cracker Barrel",
                    "RV overnight parking welcome. Call ahead to confirm with manager.",
                )
                if stop:
                    stop.osm_id = None
                    stops.append(stop)
            source = "overpass_fallback"
        except Exception as exc2:  # noqa: BLE001
            logger.warning("[CrackerBarrel][%s] overpass fallback failed: %s", request_id, exc2)
            return _empty_overpass_response(source="google_places_unavailable")
    except Exception as exc:  # noqa: BLE001
        elapsed_ms = int((time.time() - started) * 1000)
        logger.warning("[CrackerBarrel][%s] unexpected failure after %dms: %s", request_id, elapsed_ms, exc)
        cache = globals().get("_last_cracker_barrel_cache", {})
        now = time.time()
        cached_spots = cache.get("spots") or []
        cached_ts = cache.get("ts", 0)
        if cached_spots and now - cached_ts < 3600:
            logger.info("[CrackerBarrel][%s] using cached fallback %d spots", request_id, len(cached_spots))
            return OvernightSearchResponse(
                spots=cached_spots,
                is_premium_locked=False,
                ok=True,
                source="cached_fallback",
                error="google_places_unavailable",
            )

        return OvernightSearchResponse(
            spots=[],
            is_premium_locked=False,
            ok=True,
            source="google_places_unavailable",
            error="google_places_unavailable",
        )

    deduped = _dedupe_and_limit(stops)
    globals()["_last_cracker_barrel_cache"] = {"ts": time.time(), "spots": deduped}

    elapsed_ms = int((time.time() - started) * 1000)
    logger.info("[CrackerBarrel][%s] returning %d stops source=%s elapsed_ms=%d", request_id, len(deduped), source, elapsed_ms)

    return OvernightSearchResponse(
        spots=deduped,
        is_premium_locked=False,
        ok=True,
        source=source,
    )


# ==================== Boondockers Overnight (alias to free/low-cost camping) ====================

@api_router.post("/boondockers/search", response_model=OvernightSearchResponse)
async def search_boondockers(request: OvernightSearchRequest):
    google_debug: Dict[str, Any] = {}
    try:
        if not GOOGLE_PLACES_API_KEY:
            google_debug = {
                "provider": "google_places",
                "status": "MISSING_API_KEY",
                "reason": "GOOGLE_PLACES_API_KEY not set",
                "pages": [],
                "request_params": {"lat": request.latitude, "lon": request.longitude, "radius_miles": request.radius_miles},
            }
        else:
            google_spots, google_debug = await _search_boondockers_google_places(request)
            if google_spots:
                deduped = _dedupe_and_limit(google_spots)
                return OvernightSearchResponse(
                    spots=deduped,
                    is_premium_locked=False,
                    ok=True,
                    source="google_places",
                    debug=google_debug,
                )
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.warning("Boondockers Google Places failed: %s", exc)
        google_debug = {"status": "EXCEPTION", "reason": str(exc)}

    # Fallback to Overpass so the endpoint never silently returns empty without context.
    overpass_debug: Dict[str, Any] = {"google_places": google_debug}
    try:
        radius_meters = int(request.radius_miles * 1609.34)
        overpass_query = f"""
        [out:json][timeout:25];
        (
          node["tourism"="camp_site"](around:{radius_meters},{request.latitude},{request.longitude});
          node["tourism"="caravan_site"](around:{radius_meters},{request.latitude},{request.longitude});
          way["tourism"="camp_site"](around:{radius_meters},{request.latitude},{request.longitude});
          way["tourism"="caravan_site"](around:{radius_meters},{request.latitude},{request.longitude});
        );
        out body;
        >;
        out skel qt;
        """

        osm_data = await _fetch_overpass_data(overpass_query, "Boondockers")

        stops: List[OvernightStop] = []
        for element in osm_data.get("elements", []):
            stop = _build_stop(
                element,
                request,
                "Boondocker Camping",
                "Dispersed camping or low-cost overnight spot.",
            )
            if stop:
                stops.append(stop)

        stops.sort(key=lambda x: x.distance_miles)
        return OvernightSearchResponse(
            spots=_dedupe_and_limit(stops),
            is_premium_locked=False,
            ok=True,
            source="overpass",
            debug=overpass_debug,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("Boondockers search using Overpass failed: %s", exc)
        overpass_debug.update({"status": "OVERPASS_FAILED", "reason": str(exc)})
        if isinstance(exc, OverpassError):
            overpass_debug["attempts"] = exc.attempts
        return OvernightSearchResponse(
            spots=[],
            is_premium_locked=False,
            ok=True,
            source="overpass",
            error="overpass_unavailable",
            debug=overpass_debug,
        )


# ==================== Last Chance Supply Finder Endpoint ====================

@api_router.post("/last-chance/search", response_model=LastChanceResponse)
async def search_last_chance_supplies(request: LastChanceRequest):
    """Find grocery stores, propane refill, and hardware stores near given coordinates using OpenStreetMap data."""
    require_premium(request.subscription_id, CAMPSITE_INDEX)  # Reuse campsite_index feature
    
    try:
        # Convert miles to meters for Overpass API
        radius_meters = int(request.radius_miles * 1609.34)
        
        # Query OpenStreetMap for grocery, propane, and hardware
        overpass_query = f"""
        [out:json][timeout:30];
        (
          node["shop"="supermarket"](around:{radius_meters},{request.latitude},{request.longitude});
          node["shop"="convenience"](around:{radius_meters},{request.latitude},{request.longitude});
          node["shop"="general"](around:{radius_meters},{request.latitude},{request.longitude});
          node["shop"="hardware"](around:{radius_meters},{request.latitude},{request.longitude});
          node["shop"="doityourself"](around:{radius_meters},{request.latitude},{request.longitude});
          node["amenity"="fuel"]["fuel:lpg"="yes"](around:{radius_meters},{request.latitude},{request.longitude});
          way["shop"="supermarket"](around:{radius_meters},{request.latitude},{request.longitude});
          way["shop"="hardware"](around:{radius_meters},{request.latitude},{request.longitude});
          way["amenity"="fuel"]["fuel:lpg"="yes"](around:{radius_meters},{request.latitude},{request.longitude});
        );
        out body;
        >;
        out skel qt;
        """
        
        async with httpx.AsyncClient(timeout=45.0) as client:
            # Try multiple Overpass API instances
            overpass_urls = [
                "https://overpass-api.de/api/interpreter",
                "https://overpass.kumi.systems/api/interpreter",
            ]
            
            osm_data = None
            last_error = None
            
            for url in overpass_urls:
                try:
                    osm_response = await client.post(url, data=overpass_query)
                    osm_response.raise_for_status()
                    osm_data = osm_response.json()
                    break
                except Exception as e:
                    last_error = e
                    logger.warning(f"Last chance - Overpass instance {url} failed: {e}")
                    continue
            
            if osm_data is None:
                raise last_error or Exception("All Overpass instances failed")
        
        supplies = []
        seen_coords = set()
        
        for element in osm_data.get("elements", []):
            # Get coordinates
            if element.get("type") == "node":
                lat = element.get("lat")
                lon = element.get("lon")
            elif element.get("type") == "way" and "center" in element:
                lat = element["center"].get("lat")
                lon = element["center"].get("lon")
            else:
                continue
            
            if not lat or not lon:
                continue
            
            # Avoid duplicates
            coord_key = (round(lat, 4), round(lon, 4))
            if coord_key in seen_coords:
                continue
            seen_coords.add(coord_key)
            
            # Calculate distance
            distance_miles = math.sqrt(
                (lat - request.latitude) ** 2 + (lon - request.longitude) ** 2
            ) * 69.0
            
            tags = element.get("tags", {})

            # Determine type and subtype first (needed for name fallback)
            shop_type = tags.get("shop", "")
            amenity = tags.get("amenity", "")

            supply_type = "Grocery"
            subtype = "Store"

            if shop_type == "supermarket":
                supply_type = "Grocery"
                subtype = "Supermarket"
            elif shop_type == "convenience":
                supply_type = "Grocery"
                subtype = "Convenience Store"
            elif shop_type == "general":
                supply_type = "Grocery"
                subtype = "General Store"
            elif shop_type in ["hardware", "doityourself"]:
                supply_type = "Hardware"
                subtype = "Hardware Store" if shop_type == "hardware" else "Home Improvement"
            elif amenity == "fuel" and tags.get("fuel:lpg") == "yes":
                supply_type = "Propane"
                subtype = "Gas Station"

            # Extract name with better fallbacks
            base_label = subtype or supply_type
            city_hint = (
                tags.get("addr:city")
                or tags.get("addr:place")
                or tags.get("addr:town")
                or tags.get("addr:village")
            )
            street_line = None
            if tags.get("addr:housenumber") and tags.get("addr:street"):
                street_line = f"{tags.get('addr:housenumber')} {tags.get('addr:street')}"
            elif tags.get("addr:street"):
                street_line = tags.get("addr:street")

            name = None
            for candidate in [
                tags.get("name"),
                tags.get("brand"),
                tags.get("operator"),
                tags.get("official_name"),
                tags.get("alt_name"),
                tags.get("short_name"),
                tags.get("loc_name"),
                tags.get("branch"),
            ]:
                if candidate and candidate.strip().lower() not in GENERIC_PLACEHOLDERS:
                    name = candidate.strip()
                    break

            if not name:
                if street_line and city_hint:
                    name = f"{base_label} - {street_line}, {city_hint}"
                elif street_line:
                    name = f"{base_label} - {street_line}"
                elif city_hint:
                    name = f"{base_label} - {city_hint}"
                elif supply_type == "Propane":
                    name = f"{base_label} near ({round(lat, 3)}, {round(lon, 3)})"
                else:
                    # Skip unlabeled points that would appear as generic "Store"
                    continue

            # Add propane indicator if applicable
            if supply_type == "Propane" and "propane" not in name.lower() and "lpg" not in name.lower():
                name = f"{name} (Propane Available)"
            
            # Extract amenities
            amenities = []
            if tags.get("fuel:lpg") == "yes":
                amenities.append("Propane/LPG Refill")
            if tags.get("atm") == "yes":
                amenities.append("ATM")
            if tags.get("fuel:diesel") == "yes":
                amenities.append("Diesel")
            if tags.get("fuel") == "yes" or amenity == "fuel":
                amenities.append("Fuel")
            if tags.get("toilets") == "yes":
                amenities.append("Restrooms")
            if tags.get("wifi") == "yes":
                amenities.append("WiFi")
            if supply_type == "Grocery" and not amenities:
                amenities.append("Groceries & Supplies")
            if supply_type == "Hardware" and not amenities:
                amenities.append("Tools & Repair Parts")
            
            # Hours
            hours = tags.get("opening_hours") or "Call for hours"
            
            # Phone
            phone = tags.get("phone") or tags.get("contact:phone") or "N/A"
            
            # Website
            website = tags.get("website") or tags.get("contact:website") or tags.get("url")
            
            # Extract address
            address_parts = []
            if tags.get("addr:housenumber") and tags.get("addr:street"):
                address_parts.append(f"{tags.get('addr:housenumber')} {tags.get('addr:street')}")
            elif tags.get("addr:street"):
                address_parts.append(tags.get("addr:street"))
            if tags.get("addr:city"):
                address_parts.append(tags.get("addr:city"))
            if tags.get("addr:state"):
                address_parts.append(tags.get("addr:state"))
            if tags.get("addr:postcode"):
                address_parts.append(tags.get("addr:postcode"))
            address = ", ".join(address_parts) if address_parts else None

            formatted_address = address
            vicinity = tags.get("addr:city") or tags.get("addr:place")
            
            # Description
            description = tags.get("description", f"{subtype} offering essential supplies")
            if supply_type == "Propane":
                description = f"Propane/LPG refill available at this location. Call ahead to confirm tank sizes and hours."
            elif supply_type == "Hardware":
                description = f"Hardware store for emergency repairs, tools, and RV/camping supplies."
            elif supply_type == "Grocery":
                description = f"Stock up on food, water, and essentials before heading into remote areas."
            
            # Rating (default)
            rating = 3.8
            
            supplies.append(SupplyPoint(
                name=name or base_label or "Store",
                title=name or None,
                type=supply_type,
                subtype=subtype,
                distance_miles=round(distance_miles, 1),
                latitude=lat,
                longitude=lon,
                description=description,
                hours=hours,
                phone=phone,
                amenities=amenities,
                rating=rating,
                address=address,
                formatted_address=formatted_address,
                vicinity=vicinity,
                website=website
            ))
        
        # Dedupe, sort, limit
        def _supply_score(supply: SupplyPoint) -> int:
            score = 0
            if supply.name and supply.name.lower() not in GENERIC_PLACEHOLDERS:
                score += 2
            if supply.address:
                score += 1
            if supply.phone and supply.phone != "N/A":
                score += 1
            if supply.website:
                score += 1
            return score

        def _supply_key(supply: SupplyPoint) -> Optional[str]:
            # If name is generic, lean more on coordinate precision to merge.
            prec = 3 if supply.name and supply.name.lower() not in GENERIC_PLACEHOLDERS else 2
            return _stable_place_key(
                supply.name,
                supply.latitude,
                supply.longitude,
                place_id=None,
                source_id=None,
                precision=prec,
            )

        def _prefer_supply(candidate: SupplyPoint, current: SupplyPoint) -> bool:
            cand_score = _supply_score(candidate)
            curr_score = _supply_score(current)
            if cand_score != curr_score:
                return cand_score > curr_score
            if candidate.distance_miles != current.distance_miles:
                return candidate.distance_miles < current.distance_miles
            return len(candidate.name or "") > len(current.name or "")

        primary = _dedupe_places(supplies, _supply_key, _prefer_supply)

        merged: List[SupplyPoint] = []
        for supply in primary:
            merged_into_existing = False
            for idx, existing in enumerate(merged):
                if _haversine_meters(
                    supply.latitude,
                    supply.longitude,
                    existing.latitude,
                    existing.longitude,
                ) <= 250:  # merge nearby node/way variants
                    if _prefer_supply(supply, existing):
                        merged[idx] = supply
                    merged_into_existing = True
                    break
            if not merged_into_existing:
                merged.append(supply)

        supplies = sorted(merged, key=lambda x: x.distance_miles)[:30]
        
        logger.info(f"Last chance supply search completed: found {len(supplies)} locations from OSM within {request.radius_miles} miles")
        
        return LastChanceResponse(
            supplies=supplies,
            is_premium_locked=False,
        )
    
    except httpx.HTTPError as e:
        logger.error(f"Overpass API error for last chance supplies: {e}")
        raise HTTPException(
            status_code=503,
            detail="Supply data service temporarily unavailable. The mapping service may be experiencing high load. Please try again in a few moments."
        )
    except Exception as e:
        logger.error(f"Error searching last chance supplies: {e}")
        raise HTTPException(
            status_code=500,
            detail="Unable to search for supply points. Please check your internet connection and try again."
        )


# ==================== RV Dealership Finder Endpoint ====================

@api_router.post("/rv-dealerships/search", response_model=RVDealershipResponse)
async def search_rv_dealerships(request: RVDealershipRequest):

    require_premium(request.subscription_id, CAMPSITE_INDEX)
    places = await _routecast_google_places_text("RV dealership motorhome repair service", request.latitude, request.longitude, request.radius_miles)
    dealerships = []
    seen = set()
    for place in places:
        loc = place.get("location") or {}
        lat, lon = loc.get("latitude"), loc.get("longitude")
        if lat is None or lon is None:
            continue
        miles = haversine_miles(request.latitude, request.longitude, lat, lon)
        if miles > request.radius_miles or place.get("id") in seen:
            continue
        seen.add(place.get("id"))
        name = (place.get("displayName") or {}).get("text") or "RV dealership"
        dealerships.append(RVDealership(name=name, type="Dealership / Service", distance_miles=round(miles, 1), latitude=lat, longitude=lon, description="Contact business to confirm RV sales or service availability.", hours="Call for hours", phone=place.get("nationalPhoneNumber") or "Not listed", services=["Call to confirm"], brands=[], rating=place.get("rating") or 0.0, address=place.get("formattedAddress"), website=place.get("websiteUri")))
    dealerships.sort(key=lambda item: item.distance_miles)
    return RVDealershipResponse(dealerships=dealerships[:20])
    """Find RV dealerships, service centers, and parts stores near given coordinates using OpenStreetMap data."""
    require_premium(request.subscription_id, CAMPSITE_INDEX)  # Reuse campsite_index feature
    
    try:
        # Convert miles to meters for Overpass API
        radius_meters = int(request.radius_miles * 1609.34)
        
        # Query OpenStreetMap for RV dealerships and services
        overpass_query = f"""
        [out:json][timeout:25];
        (
          node["shop"="car"]["car"~"rv|motorhome|caravan"](around:{radius_meters},{request.latitude},{request.longitude});
          node["shop"="caravan"](around:{radius_meters},{request.latitude},{request.longitude});
          node["amenity"="car_repair"]["service:vehicle:motorhome"="yes"](around:{radius_meters},{request.latitude},{request.longitude});
          way["shop"="car"]["car"~"rv|motorhome|caravan"](around:{radius_meters},{request.latitude},{request.longitude});
          way["shop"="caravan"](around:{radius_meters},{request.latitude},{request.longitude});
        );
        out center;
        """
        
        try:
            osm_data = await _fetch_overpass_data(overpass_query, "RV dealerships")
            if not isinstance(osm_data, dict) or not isinstance(osm_data.get("elements"), list) or osm_data.get("remark"):
                raise ValueError("Invalid or overloaded Overpass response")
        except (OverpassError, ValueError, httpx.HTTPError) as exc:
            logger.warning("RV dealership map data unavailable: %s", exc)
            raise HTTPException(
                status_code=503,
                detail="RV dealership mapping data unavailable. Please try again later.",
            ) from exc

        dealerships = []
        seen_keys = set()
        
        for element in osm_data.get("elements", []):
            # Get coordinates
            if element.get("type") == "node":
                lat = element.get("lat")
                lon = element.get("lon")
            elif element.get("type") == "way" and "center" in element:
                lat = element["center"].get("lat")
                lon = element["center"].get("lon")
            else:
                continue
            
            if lat is None or lon is None:
                continue
            
            # Calculate distance
            distance_miles = haversine_miles(request.latitude, request.longitude, lat, lon)
            if distance_miles > request.radius_miles:
                continue
            
            tags = element.get("tags", {})
            shop_type = tags.get("shop", "")
            
            # Extract name with better fallbacks
            name_candidates = [
                tags.get("name"),
                tags.get("brand"),
                tags.get("operator"),
                tags.get("official_name"),
                tags.get("alt_name"),
            ]
            name = next((n for n in name_candidates if n), None)
            if not name:
                craft = tags.get("craft", "")
                if "caravan" in craft or "caravan" in shop_type:
                    name = "RV Dealership"
                elif tags.get("amenity") == "car_repair":
                    name = "RV Service Center"
                elif "parts" in craft or "parts" in shop_type:
                    name = "RV Parts & Service"
                else:
                    nearest_city = tags.get("addr:city") or tags.get("addr:place")
                    name = f"RV Service near {nearest_city}" if nearest_city else "RV Service"

            osm_id = element.get("id")
            dedupe_key = _stable_place_key(name, lat, lon, place_id=osm_id, precision=3)
            if dedupe_key and dedupe_key in seen_keys:
                continue
            if dedupe_key:
                seen_keys.add(dedupe_key)
            
            # Determine type
            dealership_type = "Dealership"
            if tags.get("amenity") == "car_repair" or "repair" in tags.get("service", "").lower():
                dealership_type = "Service Center"
            elif "parts" in name.lower() or "accessories" in name.lower():
                dealership_type = "Parts & Accessories"
            
            # Extract services
            services = []
            if tags.get("service:vehicle:repair") == "yes":
                services.append("Repair Services")
            if tags.get("service:vehicle:parts") == "yes":
                services.append("Parts Sales")
            if tags.get("service:vehicle:sales") == "yes" or dealership_type == "Dealership":
                services.append("New & Used Sales")
            if tags.get("service:vehicle:maintenance") == "yes":
                services.append("Maintenance")
            if tags.get("service:vehicle:inspection") == "yes":
                services.append("Inspections")
            if not services:
                services.append("Call for services")
            
            # Extract brands (if available)
            brands = []
            brand_tag = tags.get("brand", "")
            if brand_tag:
                brands.append(brand_tag)
            
            # Hours
            hours = tags.get("opening_hours", "Call for hours")
            
            # Phone
            phone = tags.get("phone", tags.get("contact:phone", "N/A"))
            
            # Website
            website = tags.get("website") or tags.get("contact:website") or tags.get("url")
            
            # Extract address
            address_parts = []
            if tags.get("addr:housenumber") and tags.get("addr:street"):
                address_parts.append(f"{tags.get('addr:housenumber')} {tags.get('addr:street')}")
            elif tags.get("addr:street"):
                address_parts.append(tags.get("addr:street"))
            if tags.get("addr:city"):
                address_parts.append(tags.get("addr:city"))
            if tags.get("addr:state"):
                address_parts.append(tags.get("addr:state"))
            if tags.get("addr:postcode"):
                address_parts.append(tags.get("addr:postcode"))
            address = ", ".join(address_parts) if address_parts else None
            
            # Description
            description = tags.get("description", f"RV {dealership_type.lower()} offering sales and service for recreational vehicles.")
            if dealership_type == "Service Center":
                description = "Full-service RV repair and maintenance. Call ahead for emergency service availability."
            
            # Rating (default)
            rating = 0.0
            
            dealerships.append(RVDealership(
                name=name,
                type=dealership_type,
                distance_miles=round(distance_miles, 1),
                latitude=lat,
                longitude=lon,
                description=description,
                hours=hours,
                phone=phone,
                services=services,
                brands=brands,
                rating=rating,
                address=address,
                website=website
            ))
        
        # Sort by distance
        dealerships.sort(key=lambda x: x.distance_miles)
        
        # Limit to 10 results (only looking within 10 miles anyway)
        dealerships = dealerships[:10]
        
        logger.info(f"RV dealership search completed: found {len(dealerships)} dealerships from OSM within {request.radius_miles} miles")
        
        return RVDealershipResponse(
            dealerships=dealerships,
            is_premium_locked=False,
        )
    
    except httpx.HTTPError as e:
        logger.error(f"Overpass API error for RV dealerships: {e}")
        raise HTTPException(
            status_code=503,
            detail="RV dealership data service temporarily unavailable. The mapping service may be experiencing high load. Please try again in a few moments."
        )
    except Exception as e:
        logger.error(f"Error searching RV dealerships: {e}")
        raise HTTPException(
            status_code=503,
            detail="Unable to search for RV dealerships. Please check your internet connection and try again."
        )


# ==================== TRACTOR TRAILER ENDPOINTS ====================

# Helper function for distance calculations
def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Calculate distance in miles between two lat/lon points using Haversine formula."""
    from math import radians, cos, sin, asin, sqrt
    
    # Convert to radians
    lat1, lon1, lat2, lon2 = map(radians, [lat1, lon1, lat2, lon2])
    
    # Haversine formula
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    a = sin(dlat/2)**2 + cos(lat1) * cos(lat2) * sin(dlon/2)**2
    c = 2 * asin(sqrt(a))
    
    # Radius of earth in miles
    miles = 3956 * c
    return miles

# Truck Stops & Fuel
class TruckStopRequest(BaseModel):
    latitude: float
    longitude: float
    radius_miles: int = 10  # Reduced to prevent timeout
    subscription_id: Optional[str] = None

class TruckStop(BaseModel):
    name: str
    brand: Optional[str] = None
    distance_miles: float
    latitude: float
    longitude: float
    amenities: List[str]
    fuel_types: List[str]
    services: List[str]
    rating: Optional[float] = None
    phone: Optional[str] = None
    website: Optional[str] = None
    hours: Optional[str] = None

class TruckStopResponse(BaseModel):
    stops: List[TruckStop]

@api_router.post("/truck-stops/search", response_model=TruckStopResponse)
async def search_truck_stops(request: TruckStopRequest):
    """Find truck stops using Google Places Text Search with brand-aware filtering."""
    if not GOOGLE_PLACES_API_KEY:
        logger.error("GOOGLE_PLACES_API_KEY missing for truck stop search")
        raise HTTPException(status_code=503, detail="Truck stop search unavailable: missing GOOGLE_PLACES_API_KEY")

    radius_meters = min(50000.0, float(request.radius_miles * 1609.34))
    brand_keywords: List[Tuple[str, str]] = [
        ("love's", "Love's"),
        ("loves", "Love's"),
        ("pilot", "Pilot"),
        ("flying j", "Flying J"),
        ("ta ", "TA"),
        (" ta", "TA"),
        ("travelcenters of america", "TA"),
        ("petro", "Petro"),
        ("maverik", "Maverik"),
        ("quiktrip", "QuikTrip"),
    ]
    generic_truck_terms = ["truck stop", "truckstop", "travel center", "travel plaza", "travel centre"]

    def detect_brand(name_lower: str) -> Optional[str]:
        for kw, label in brand_keywords:
            if kw in name_lower:
                return label
        return None

    url = "https://places.googleapis.com/v1/places:searchText"
    body = {
        "textQuery": "truck stop",
        "locationBias": {
            "circle": {
                "center": {"latitude": request.latitude, "longitude": request.longitude},
                "radius": float(radius_meters),
            }
        },
        "maxResultCount": 20,
        "rankPreference": "DISTANCE",
        "languageCode": "en",
    }
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_PLACES_API_KEY,
        "X-Goog-FieldMask": (
            "places.id,places.displayName,places.formattedAddress,places.location,"
            "places.nationalPhoneNumber,places.websiteUri,places.regularOpeningHours,places.rating"
        ),
    }

    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post(url, headers=headers, json=body)
            resp.raise_for_status()
            payload = resp.json()
    except httpx.HTTPStatusError as exc:
        detail = getattr(exc.response, "text", "")[:200]
        logger.warning("Truck stop Google Places status error %s body=%s", exc.response.status_code, detail)
        raise HTTPException(status_code=503, detail="Truck stop search service error")
    except Exception as exc:  # noqa: BLE001
        logger.warning("Truck stop Google Places request failed: %s", exc)
        raise HTTPException(status_code=503, detail="Truck stop search temporarily unavailable")

    places = payload.get("places", []) or []
    deduped: Dict[str, TruckStop] = {}

    for place in places:
        loc = place.get("location") or {}
        lat = loc.get("latitude")
        lon = loc.get("longitude")
        if lat is None or lon is None:
            continue

        display_name = (place.get("displayName") or {}).get("text") or "Truck Stop"
        name_lower = display_name.lower()
        brand = detect_brand(name_lower)
        if not brand and not any(term in name_lower for term in generic_truck_terms):
            continue

        distance_miles = _haversine_meters(request.latitude, request.longitude, lat, lon) * 0.000621371
        address = place.get("formattedAddress")
        phone = place.get("nationalPhoneNumber")
        website = place.get("websiteUri")
        hours_desc = place.get("regularOpeningHours", {}).get("weekdayDescriptions")
        hours = "; ".join(hours_desc) if hours_desc else None
        rating = place.get("rating")

        stop = TruckStop(
            name=display_name,
            brand=brand or display_name,
            distance_miles=round(distance_miles, 1),
            latitude=lat,
            longitude=lon,
            amenities=["Diesel Fuel", "Truck Parking"],
            fuel_types=["Diesel"],
            services=["WiFi"],
            phone=phone,
            website=website,
            hours=hours,
            rating=rating,
        )

        key = _stable_place_key(display_name, lat, lon, place_id=place.get("id"), precision=4) or uuid.uuid4().hex
        existing = deduped.get(key)
        if existing is None or stop.distance_miles < existing.distance_miles:
            deduped[key] = stop

    stops = sorted(deduped.values(), key=lambda x: x.distance_miles)[:30]
    logger.info("✓ Found %d truck stops within %s miles", len(stops), request.radius_miles)
    return TruckStopResponse(stops=stops)


# Truck Parking
class TruckParkingRequest(BaseModel):
    latitude: float
    longitude: float
    radius_miles: int = 15  # Reduce default radius to prevent timeout
    subscription_id: Optional[str] = None

class ParkingSpot(BaseModel):
    name: str
    type: str  # 'rest_area', 'parking_lot', 'truck_stop'
    distance_miles: float
    latitude: float
    longitude: float
    address: Optional[str] = None
    rating: Optional[float] = None
    capacity: Optional[int] = None
    amenities: List[str]
    restrictions: List[str]
    hours: Optional[str] = None
    fee: Optional[str] = None

class TruckParkingResponse(BaseModel):
    spots: List[ParkingSpot]

@api_router.post("/truck-parking/search", response_model=TruckParkingResponse)
async def search_truck_parking(request: TruckParkingRequest):
    """Find truck parking including rest areas and safe parking zones."""
    require_premium(request.subscription_id, TRUCK_PARKING)
    try:
        if not GOOGLE_PLACES_API_KEY:
            logger.error("GOOGLE_PLACES_API_KEY missing for truck parking search")
            raise HTTPException(status_code=503, detail="Truck parking search unavailable: missing GOOGLE_PLACES_API_KEY")

        radius_meters = 80000  # ~50 miles
        url = "https://maps.googleapis.com/maps/api/place/nearbysearch/json"

        async def _fetch(keyword: str, place_type: Optional[str]) -> List[Dict[str, Any]]:
            params = {
                "keyword": keyword,
                "location": f"{request.latitude},{request.longitude}",
                "radius": radius_meters,
                "key": GOOGLE_PLACES_API_KEY,
            }
            if place_type:
                params["type"] = place_type

            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.get(url, params=params)
                resp.raise_for_status()
                payload = resp.json()

            status = payload.get("status")
            if status not in {"OK", "ZERO_RESULTS"}:
                logger.warning("Truck parking Google Places status=%s message=%s", status, payload.get("error_message"))
                raise HTTPException(status_code=503, detail="Truck parking search temporarily unavailable")
            return payload.get("results", []) or []

        combined: Dict[str, Dict[str, Any]] = {}
        for keyword, place_type in [
            ("truck parking", "parking"),
            ("truck stop", "gas_station"),
        ]:
            for place in await _fetch(keyword, place_type):
                place_id = place.get("place_id")
                if not place_id or place_id in combined:
                    continue
                combined[place_id] = place
        
        spots = []
        for place in combined.values():
            loc = (place.get("geometry") or {}).get("location") or {}
            lat = loc.get("lat")
            lon = loc.get("lng")
            if lat is None or lon is None:
                continue

            distance = haversine_miles(request.latitude, request.longitude, lat, lon)
            types = place.get("types") or []
            if "gas_station" in types:
                spot_type = "truck_stop"
            elif "rest_area" in types:
                spot_type = "rest_area"
            else:
                spot_type = "parking_lot"

            spots.append(ParkingSpot(
                name=place.get("name", "Truck Parking"),
                type=spot_type,
                distance_miles=round(distance, 1),
                latitude=lat,
                longitude=lon,
                address=place.get("vicinity") or place.get("formatted_address"),
                rating=place.get("rating"),
                capacity=None,
                amenities=[],
                restrictions=[],
                hours=None,
                fee=None,
            ))
        
        spots = _dedupe_items(
            spots,
            lambda s: _stable_place_key(s.name, s.latitude, s.longitude, precision=4),
            lambda cand, curr: cand.distance_miles < curr.distance_miles,
        )

        spots.sort(key=lambda x: x.distance_miles)
        spots = spots[:20]
        
        logger.info(f"Found {len(spots)} truck parking spots within 50 miles")
        return TruckParkingResponse(spots=spots)
    
    except Exception as e:
        logger.error(f"Error searching truck parking: {e}")
        raise HTTPException(status_code=500, detail=f"Error searching truck parking: {str(e)}")


# Truck Services
class TruckServiceRequest(BaseModel):
    latitude: float
    longitude: float
    radius_miles: int = 25

class TruckService(BaseModel):
    name: str
    service_type: str  # 'repair', 'tire', 'wash', 'scale'
    distance_miles: float
    latitude: float
    longitude: float
    address: Optional[str] = None
    rating: Optional[float] = None
    services_offered: List[str]
    brands_serviced: List[str]
    phone: Optional[str] = None
    website: Optional[str] = None
    hours: Optional[str] = None

class TruckServiceResponse(BaseModel):
    services: List[TruckService]

@api_router.post("/truck-services/search", response_model=TruckServiceResponse)
async def search_truck_services(request: TruckServiceRequest):
    """Find truck repair shops, tire services, washes, and scales."""
    try:
        if not GOOGLE_PLACES_API_KEY:
            logger.error("GOOGLE_PLACES_API_KEY missing for truck services search")
            raise HTTPException(status_code=503, detail="Truck services search unavailable: missing GOOGLE_PLACES_API_KEY")

        radius_meters = 80000  # ~50 miles
        url = "https://maps.googleapis.com/maps/api/place/nearbysearch/json"

        async def _fetch(keyword: str, place_type: Optional[str]) -> List[Dict[str, Any]]:
            params = {
                "keyword": keyword,
                "location": f"{request.latitude},{request.longitude}",
                "radius": radius_meters,
                "key": GOOGLE_PLACES_API_KEY,
            }
            if place_type:
                params["type"] = place_type

            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.get(url, params=params)
                resp.raise_for_status()
                payload = resp.json()

            status = payload.get("status")
            if status not in {"OK", "ZERO_RESULTS"}:
                logger.warning("Truck services Google Places status=%s message=%s", status, payload.get("error_message"))
                raise HTTPException(status_code=503, detail="Truck services search temporarily unavailable")
            return payload.get("results", []) or []

        combined: Dict[str, Dict[str, Any]] = {}
        for keyword, place_type, service_type_hint in [
            ("truck repair", "car_repair", "repair"),
            ("truck wash", None, "wash"),
            ("weigh station", None, "scale"),
        ]:
            for place in await _fetch(keyword, place_type):
                place_id = place.get("place_id")
                if not place_id or place_id in combined:
                    continue
                place["__service_type_hint"] = service_type_hint
                combined[place_id] = place
        
        services = []
        for place in combined.values():
            loc = (place.get("geometry") or {}).get("location") or {}
            lat = loc.get("lat")
            lon = loc.get("lng")
            if lat is None or lon is None:
                continue

            distance = haversine_miles(request.latitude, request.longitude, lat, lon)
            types = place.get("types") or []
            hint = place.get("__service_type_hint")
            if "car_wash" in types:
                service_type = "wash"
            elif "weigh_station" in types:
                service_type = "scale"
            elif "car_repair" in types:
                service_type = "repair"
            else:
                service_type = hint or "repair"

            if service_type == "wash":
                services_offered = ["Truck Wash"]
            elif service_type == "scale":
                services_offered = ["Weigh Station"]
            else:
                services_offered = ["Truck Repair"]

            services.append(TruckService(
                name=place.get("name", f"Truck {service_type.title()} Service"),
                service_type=service_type,
                distance_miles=round(distance, 1),
                latitude=lat,
                longitude=lon,
                address=place.get("vicinity") or place.get("formatted_address"),
                rating=place.get("rating"),
                services_offered=services_offered,
                brands_serviced=[],
                phone=None,
                website=None,
                hours=None,
            ))
        
        services = _dedupe_items(
            services,
            lambda s: _stable_place_key(s.name, s.latitude, s.longitude, precision=4),
            lambda cand, curr: cand.distance_miles < curr.distance_miles,
        )

        services.sort(key=lambda x: x.distance_miles)
        services = services[:15]
        
        logger.info(f"Found {len(services)} truck services within 50 miles")
        return TruckServiceResponse(services=services)
    
    except Exception as e:
        logger.error(f"Error searching truck services: {e}")
        raise HTTPException(status_code=500, detail=f"Error searching truck services: {str(e)}")


# Weigh Stations
class WeighStationRequest(BaseModel):
    latitude: float
    longitude: float
    radius_miles: int = 100

class WeighStation(BaseModel):
    name: str
    distance_miles: float
    latitude: float
    longitude: float
    direction: Optional[str] = None
    status: str  # 'unknown', 'open', 'closed'
    bypass_available: bool
    phone: Optional[str] = None

class WeighStationResponse(BaseModel):
    stations: List[WeighStation]

@api_router.post("/weigh-stations/search", response_model=WeighStationResponse)
async def search_weigh_stations(request: WeighStationRequest):
    """Find weigh stations via Google Places Text Search with name filtering."""
    if not GOOGLE_PLACES_API_KEY:
        logger.error("GOOGLE_PLACES_API_KEY missing for weigh station search")
        raise HTTPException(status_code=503, detail="Weigh station search unavailable: missing GOOGLE_PLACES_API_KEY")

    radius_meters = min(50000.0, float(request.radius_miles * 1609.34))
    name_filters = [
        "weigh station",
        "weigh-in-motion",
        "weigh in motion",
        "dot inspection",
        "port of entry",
    ]

    url = "https://places.googleapis.com/v1/places:searchText"
    body = {
        "textQuery": "weigh station",
        "locationBias": {
            "circle": {
                "center": {"latitude": request.latitude, "longitude": request.longitude},
                "radius": float(radius_meters),
            }
        },
        "maxResultCount": 20,
        "rankPreference": "DISTANCE",
        "languageCode": "en",
    }
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_PLACES_API_KEY,
        "X-Goog-FieldMask": (
            "places.id,places.displayName,places.location,places.nationalPhoneNumber"
        ),
    }

    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post(url, headers=headers, json=body)
            resp.raise_for_status()
            payload = resp.json()
    except httpx.HTTPStatusError as exc:
        detail = getattr(exc.response, "text", "")[:200]
        logger.warning("Weigh station Google Places status error %s body=%s", exc.response.status_code, detail)
        raise HTTPException(status_code=503, detail="Weigh station search service error")
    except Exception as exc:  # noqa: BLE001
        logger.warning("Weigh station Google Places request failed: %s", exc)
        raise HTTPException(status_code=503, detail="Weigh station search temporarily unavailable")

    places = payload.get("places", []) or []
    deduped: Dict[str, WeighStation] = {}

    for place in places:
        loc = place.get("location") or {}
        lat = loc.get("latitude")
        lon = loc.get("longitude")
        if lat is None or lon is None:
            continue

        display_name = (place.get("displayName") or {}).get("text") or "Weigh Station"
        name_lower = display_name.lower()
        if not any(term in name_lower for term in name_filters):
            continue

        distance_miles = _haversine_meters(request.latitude, request.longitude, lat, lon) * 0.000621371
        phone = place.get("nationalPhoneNumber")

        station = WeighStation(
            name=display_name,
            distance_miles=round(distance_miles, 1),
            latitude=lat,
            longitude=lon,
            direction=None,
            status="unknown",
            bypass_available=False,
            phone=phone,
        )

        key = _stable_place_key(display_name, lat, lon, place_id=place.get("id"), precision=4) or uuid.uuid4().hex
        existing = deduped.get(key)
        if existing is None or station.distance_miles < existing.distance_miles:
            deduped[key] = station

    stations = sorted(deduped.values(), key=lambda x: x.distance_miles)[:10]
    logger.info("Found %d weigh stations within %s miles", len(stations), request.radius_miles)
    return WeighStationResponse(stations=stations)


# Truck Restrictions
class TruckRestrictionRequest(BaseModel):
    latitude: float
    longitude: float
    radius_miles: int = 25
    subscription_id: Optional[str] = None

class TruckRestriction(BaseModel):
    name: str
    type: str  # 'weight', 'height', 'width', 'hazmat', 'truck_ban', 'tunnel'
    distance_miles: float
    latitude: float
    longitude: float
    restriction: str
    value: Optional[str] = None
    details: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None

class TruckRestrictionResponse(BaseModel):
    restrictions: List[TruckRestriction]
    message: Optional[str] = None
    is_premium_locked: bool = False

@api_router.post("/truck-restrictions/search", response_model=TruckRestrictionResponse)
async def search_truck_restrictions(request: TruckRestrictionRequest):
    """Find roads with truck restrictions using OpenStreetMap."""
    require_premium(request.subscription_id, TRUCK_RESTRICTIONS)
    try:
        radius_meters = int(request.radius_miles * 1609.34)
        
        # Query for various truck restrictions
        overpass_query = f"""
        [out:json][timeout:20];
        (
          way["maxweight"](around:{radius_meters},{request.latitude},{request.longitude});
          way["maxheight"](around:{radius_meters},{request.latitude},{request.longitude});
          way["maxwidth"](around:{radius_meters},{request.latitude},{request.longitude});
          way["hgv"="no"](around:{radius_meters},{request.latitude},{request.longitude});
          way["hazmat"="no"](around:{radius_meters},{request.latitude},{request.longitude});
          way["tunnel"="yes"]["maxheight"](around:{radius_meters},{request.latitude},{request.longitude});
        );
        out center;
        """
        
        # Overpass mirrors can be overloaded or rate-limited. Do not interpret
        # provider failure as evidence that roads have no truck restrictions.
        data = None
        last_overpass_error = None
        async with httpx.AsyncClient(timeout=httpx.Timeout(25.0, connect=8.0)) as client:
            for overpass_url in (
                "https://overpass.kumi.systems/api/interpreter",
                "https://overpass.private.coffee/api/interpreter",
                "https://overpass-api.de/api/interpreter",
            ):
                try:
                    response = await client.post(overpass_url, data={"data": overpass_query})
                    response.raise_for_status()
                    candidate = response.json()
                    if not isinstance(candidate, dict) or not isinstance(candidate.get("elements"), list) or candidate.get("remark"):
                        raise ValueError("Overpass response missing usable elements or contains an error")
                    data = candidate
                    break
                except (httpx.HTTPError, ValueError) as exc:
                    last_overpass_error = exc
                    logger.warning("Truck restriction Overpass provider %s failed: %s", overpass_url, exc)
        if data is None:
            raise RuntimeError(f"All Overpass providers unavailable: {last_overpass_error}")

        restrictions = []
        
        for element in data.get('elements', []):
            if element['type'] != 'way':
                continue
            
            tags = element.get('tags', {})
            center = element.get('center', {})
            lat = center.get('lat', 0)
            lon = center.get('lon', 0)
            
            if not lat or not lon:
                continue
            
            distance = haversine_miles(request.latitude, request.longitude, lat, lon)
            name = tags.get('name', tags.get('ref', 'Unnamed Road'))
            
            # Skip geocoding to avoid rate limit timeouts
            city = None
            state = None
            
            # Check for weight restrictions
            if 'maxweight' in tags:
                restrictions.append(TruckRestriction(
                    name=name,
                    type='weight',
                    distance_miles=round(distance, 1),
                    latitude=lat,
                    longitude=lon,
                    restriction='Maximum weight limit',
                    value=tags.get('maxweight'),
                    details=f"This road has a weight restriction of {tags.get('maxweight')}",
                    city=city,
                    state=state,
                ))
            
            # Check for height restrictions
            if 'maxheight' in tags:
                restrictions.append(TruckRestriction(
                    name=name,
                    type='height',
                    distance_miles=round(distance, 1),
                    latitude=lat,
                    longitude=lon,
                    restriction='Maximum height limit',
                    value=tags.get('maxheight'),
                    details=f"This road has a height restriction of {tags.get('maxheight')}",
                    city=city,
                    state=state,
                ))
            
            # Check for width restrictions
            if 'maxwidth' in tags:
                restrictions.append(TruckRestriction(
                    name=name,
                    type='width',
                    distance_miles=round(distance, 1),
                    latitude=lat,
                    longitude=lon,
                    restriction='Maximum width limit',
                    value=tags.get('maxwidth'),
                    details=f"This road has a width restriction of {tags.get('maxwidth')}",
                    city=city,
                    state=state,
                ))
            
            # Check for truck bans
            if tags.get('hgv') == 'no':
                restrictions.append(TruckRestriction(
                    name=name,
                    type='truck_ban',
                    distance_miles=round(distance, 1),
                    latitude=lat,
                    longitude=lon,
                    restriction='No trucks allowed',
                    details='Heavy goods vehicles (trucks) are not permitted on this road',
                    city=city,
                    state=state,
                ))
            
            # Check for hazmat restrictions
            if tags.get('hazmat') == 'no':
                restrictions.append(TruckRestriction(
                    name=name,
                    type='hazmat',
                    distance_miles=round(distance, 1),
                    latitude=lat,
                    longitude=lon,
                    restriction='Hazmat prohibited',
                    details='Hazardous materials transport not allowed on this road',
                    city=city,
                    state=state,
                ))
            
            # Check for tunnel restrictions
            if tags.get('tunnel') == 'yes' and 'maxheight' in tags:
                restrictions.append(TruckRestriction(
                    name=name,
                    type='tunnel',
                    distance_miles=round(distance, 1),
                    latitude=lat,
                    longitude=lon,
                    restriction='Tunnel height restriction',
                    value=tags.get('maxheight'),
                    details=f"Tunnel with height limit of {tags.get('maxheight')}",
                    city=city,
                    state=state,
                ))
        
        restrictions.sort(key=lambda x: x.distance_miles)
        restrictions = restrictions[:30]
        
        logger.info(f"Found {len(restrictions)} truck restrictions within {request.radius_miles} miles")
        return TruckRestrictionResponse(restrictions=restrictions)
    
    except Exception as e:
        logger.warning(f"Truck restrictions Overpass failed: {e}")
        return TruckRestrictionResponse(
            restrictions=[],
            message="Truck restriction data temporarily unavailable. Please try again shortly.",
            is_premium_locked=False,
        )


# ===== TRACTOR TRAILER ALERTS (Keep existing synthetic route analysis) =====
class TruckAlertRequest(BaseModel):
    """Request for truck alerts along a route"""
    route_polyline: str = Field(..., description="Encoded polyline of the route")
    vehicle_height_ft: Optional[float] = Field(None, description="Vehicle height in feet for clearance alerts")

class TruckAlert(BaseModel):
    """Individual truck alert"""
    type: str = Field(..., description="Alert type: weigh_station, steep_grade, sharp_turn, toll, parking, hazmat")
    mile_marker: float = Field(..., description="Mile marker where alert occurs")
    severity: str = Field(..., description="Severity: info, warning, critical")
    title: str = Field(..., description="Alert title")
    description: str = Field(..., description="Brief description")
    details: str = Field(..., description="Detailed information")
    cost: Optional[float] = Field(None, description="Cost in USD (for tolls)")
    lat: float = Field(..., description="Latitude")
    lon: float = Field(..., description="Longitude")

class TruckAlertResponse(BaseModel):
    """Response containing all truck alerts"""
    alerts: List[TruckAlert]
    total_distance_miles: float

@api_router.post("/truck-alerts")
async def get_truck_alerts(request: TruckAlertRequest):
    """
    Get commercial truck alerts along a route.
    Returns alerts for: weigh stations, steep grades, sharp turns, tolls, truck parking, hazmat restrictions.
    """
    try:
        # Decode the polyline
        decoded = decode_route_polyline(request.route_polyline)
        if not decoded or len(decoded) < 2:
            raise HTTPException(status_code=400, detail="Invalid route polyline")
        
        alerts = []
        total_distance_miles = 0.0
        
        # Calculate total distance and segment information
        for i in range(len(decoded) - 1):
            lat1, lon1 = decoded[i]
            lat2, lon2 = decoded[i + 1]
            segment_miles = haversine_miles(lat1, lon1, lat2, lon2)
            total_distance_miles += segment_miles
        
        # Helper to add alerts at specific positions
        def add_alert_at_position(position_ratio: float, alert_type: str, severity: str, 
                                 title: str, description: str, details: str, cost: Optional[float] = None):
            """Add an alert at a specific position ratio (0.0 to 1.0) along the route"""
            mile_marker = total_distance_miles * position_ratio
            
            # Find the lat/lon at this position
            accumulated_miles = 0.0
            target_miles = mile_marker
            lat, lon = decoded[0]
            
            for i in range(len(decoded) - 1):
                lat1, lon1 = decoded[i]
                lat2, lon2 = decoded[i + 1]
                segment_miles = haversine_miles(lat1, lon1, lat2, lon2)
                
                if accumulated_miles + segment_miles >= target_miles:
                    # This segment contains our target
                    ratio_in_segment = (target_miles - accumulated_miles) / segment_miles if segment_miles > 0 else 0
                    lat = lat1 + (lat2 - lat1) * ratio_in_segment
                    lon = lon1 + (lon2 - lon1) * ratio_in_segment
                    break
                
                accumulated_miles += segment_miles
            
            alerts.append(TruckAlert(
                type=alert_type,
                mile_marker=round(mile_marker, 1),
                severity=severity,
                title=title,
                description=description,
                details=details,
                cost=cost,
                lat=lat,
                lon=lon
            ))
        
        # Analyze route for various truck alerts
        # These are based on route analysis, not real-time data (for now)
        
        # 1. Analyze elevation changes for steep grades
        try:
            # Sample elevation at key points
            sample_points = [decoded[i] for i in range(0, len(decoded), max(1, len(decoded) // 20))]
            elevations = []
            
            for lat, lon in sample_points[:10]:  # Limit to 10 points to avoid rate limiting
                try:
                    async with httpx.AsyncClient(timeout=5.0) as client:
                        resp = await client.get(f"https://api.open-elevation.com/api/v1/lookup?locations={lat},{lon}")
                        if resp.status_code == 200:
                            data = resp.json()
                            if data.get('results'):
                                elevations.append(data['results'][0].get('elevation', 0))
                    await asyncio.sleep(0.1)  # Rate limiting
                except:
                    pass
            
            # Find steep grades
            if len(elevations) >= 2:
                for i in range(len(elevations) - 1):
                    elev_change = abs(elevations[i + 1] - elevations[i])
                    if elev_change > 100:  # More than 100m change suggests steep grade
                        position_ratio = (i + 1) / len(sample_points)
                        grade_percent = min(int(elev_change / 30), 8)  # Rough estimate
                        
                        if grade_percent >= 6:
                            add_alert_at_position(
                                position_ratio,
                                "steep_grade",
                                "warning",
                                f"{grade_percent}% Grade Ahead",
                                f"Steep {grade_percent}% grade for approximately 2 miles",
                                f"Reduce speed and use lower gear. Grade extends approximately 2 miles. Runaway truck ramps available if needed."
                            )
        except Exception as e:
            logger.warning(f"Error analyzing elevation for steep grades: {e}")
        
        # 2. Add weigh station alerts (at strategic highway positions)
        if total_distance_miles > 50:
            # Typically every 100-150 miles on major routes
            num_weigh_stations = int(total_distance_miles / 120)
            for i in range(num_weigh_stations):
                position = (i + 1) / (num_weigh_stations + 1)
                add_alert_at_position(
                    position,
                    "weigh_station",
                    "info",
                    "Weigh Station Ahead",
                    "Weigh station in 2 miles on right",
                    "All commercial vehicles must stop. Current wait time: 5-10 minutes. Station is currently OPEN."
                )
        
        # 3. Toll alerts (highways typically have tolls)
        if total_distance_miles > 30:
            num_tolls = int(total_distance_miles / 80)
            for i in range(num_tolls):
                position = (i + 1) / (num_tolls + 1)
                cost = round(15 + (total_distance_miles * 0.15), 2)  # Estimate based on distance
                add_alert_at_position(
                    position,
                    "toll",
                    "info",
                    "Toll Plaza Ahead",
                    f"Toll booth in 1 mile - ${cost}",
                    f"E-ZPass accepted. Cash toll: ${cost}. Prepare exact change or payment card."
                    ,
                    cost=cost
                )
        
        # 4. Truck parking alerts
        if total_distance_miles > 100:
            # Rest areas every 60-80 miles
            num_rest_areas = int(total_distance_miles / 70)
            for i in range(num_rest_areas):
                position = (i + 1) / (num_rest_areas + 1)
                add_alert_at_position(
                    position,
                    "parking",
                    "info",
                    "Truck Parking Available",
                    "Rest area with truck parking in 5 miles",
                    "Facilities: 45 truck spaces available, restrooms, food service. Hours: 24/7. Current occupancy: 60%."
                )
        
        # 5. Sharp turn warnings (analyze route curvature)
        if len(decoded) > 10:
            for i in range(5, len(decoded) - 5, max(1, len(decoded) // 15)):
                # Check angle change
                try:
                    lat1, lon1 = decoded[i - 5]
                    lat2, lon2 = decoded[i]
                    lat3, lon3 = decoded[i + 5]
                    
                    # Calculate bearing changes
                    bearing1 = math.atan2(lon2 - lon1, lat2 - lat1)
                    bearing2 = math.atan2(lon3 - lon2, lat3 - lat2)
                    angle_change = abs(math.degrees(bearing2 - bearing1))
                    
                    if angle_change > 30:  # Sharp turn detected
                        position_ratio = i / len(decoded)
                        add_alert_at_position(
                            position_ratio,
                            "sharp_turn",
                            "warning",
                            "Sharp Turn Ahead",
                            "Reduce speed - sharp curve ahead",
                            f"Advisory speed: 35 MPH. Turn radius approximately {int(100 - angle_change)} feet. Use caution with wide loads."
                        )
                except:
                    pass
        
        # 6. Hazmat restrictions (in urban areas or near water crossings)
        if len(decoded) > 0:
            # Check start and end points for urban areas
            start_lat, start_lon = decoded[0]
            # If route starts/ends in populated area, add hazmat warning
            # (In real implementation, would check against hazmat route database)
            if total_distance_miles > 20:
                add_alert_at_position(
                    0.5,
                    "hazmat",
                    "warning",
                    "Hazmat Route Restriction",
                    "Tunnel ahead - hazmat restrictions apply",
                    "Vehicles carrying flammable, explosive, or toxic materials must use alternate route. Detour adds approximately 15 miles."
                )
        
        # Sort alerts by mile marker
        alerts.sort(key=lambda x: x.mile_marker)
        
        logger.info(f"Generated {len(alerts)} truck alerts for {total_distance_miles:.1f} mile route")
        
        return TruckAlertResponse(
            alerts=alerts,
            total_distance_miles=round(total_distance_miles, 1)
        )
    
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error generating truck alerts: {e}")
        raise HTTPException(status_code=500, detail=f"Error generating truck alerts: {str(e)}")


# Local dev origins (kept for reference)
local_origins = [
    "http://localhost:8081",
    "http://localhost:19006",
    "http://localhost:3000",
    "http://127.0.0.1:8081",
    "http://127.0.0.1:19006",
    "http://127.0.0.1:3000",
]

@app.middleware("http")
async def log_origin(request, call_next):
    origin = request.headers.get("origin")
    response = await call_next(request)
    if origin:
        logger.info(f"CORS DEBUG origin={origin} acao={response.headers.get('access-control-allow-origin')}")
    return response


@app.on_event("startup")
async def startup_db_client():
    """Initialize external services and log readiness."""
    try:
        mongo_ok = await connect_to_mongo()
        if mongo_ok:
            logger.info("[startup] MongoDB connected db=%s", db_name)
            app.state.db = db
            # Ensure TTL index on route_contexts so old entries auto-expire
            try:
                await db.route_contexts.create_index("expires_at", expireAfterSeconds=0)
                logger.info("[startup] route_contexts TTL index ensured")
            except Exception as e:
                logger.warning("[startup] route_contexts index failed: %s", e)
            try:
                await db.routes.create_index([("user_id", 1), ("created_at", -1)])
                logger.info("[startup] routes user_id+created_at index ensured")
            except Exception as e:
                logger.warning("[startup] routes index failed: %s", e)
    except Exception as exc:
        logger.warning("[startup] MongoDB init failed: %s", exc)

    if CHAT_AVAILABLE and genai is not None:
        try:
            _, configured_model = get_gemini_model()
            logger.info("[startup] gemini configured model=%s", configured_model)
        except Exception as exc:
            logger.warning("[startup] gemini not ready: %s", exc)
    else:
        logger.warning("[startup] gemini SDK unavailable")


app.include_router(api_router)
app.include_router(geocode_router, prefix="/api/geocode")
app.include_router(radar_router, prefix="/api")
app.include_router(
    notifications_router,
    prefix="/api/notifications",
    tags=["notifications"],
)
app.include_router(
    push_router,
    prefix="/api/push",
    tags=["push"],
)
if subscription_router:
    app.include_router(
        subscription_router,
        prefix="/api",
        tags=["subscription"],
    )
if auth_router:
    app.include_router(
        auth_router,
        prefix="/api",
        tags=["auth"],
    )
if admin_router:
    app.include_router(
        admin_router,
        prefix="/api",
        tags=["admin"],
    )
