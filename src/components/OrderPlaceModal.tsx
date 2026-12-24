import { getBiofuelSpecification } from '../utils/biofuelSpecification';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { X, Check, Loader2, CheckCircle2, AlertTriangle, ChevronDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Product, DeliveryPoint, AvailabilityWindow, MarketProduct } from '../types';
import { useNamespace } from '../hooks/useNamespace';
import {
    SPOT_WINDOW,
    getAvailabilityWindowOptions,
    getAvailabilityWindowSummary,
} from '../utils/availabilityWindow';
import { VerdaxisSelect } from './ui/VerdaxisSelect';
import { ApiError, api, isKycRequiredError } from '../services/api';
import { formatMarketProduct, getProductDisplayName, isOrderbookProduct } from '../utils/marketProduct';
import { isApprovedTradingPortName } from '../utils/tradingPorts';
import { UCOME_MARKETPLACE_PATH } from '../utils/sliceUrl';
import { analytics } from '../services/analytics';
import { useMarketSupport } from '../context/MarketSupportContext';
import { DrawnCheck } from './motion/DrawnCheck';
import { MarketSupportFinalConfirmation, type MarketSupportConfirmation, type MarketSupportDraftSummary } from './market-support/MarketSupportFinalConfirmation';
import { KycRequiredNotice } from './kyc/KycRequiredNotice';
import i18n from '../i18n';
import { formatOrderExpiry } from '../utils/fuel';
import { getAuthGeneration } from '../services/authToken';
import { formatQuantity, formatUsd } from '../utils/numberFormat';
import { getMarketSupportContextId } from '../services/marketSupportContextStore';
import { createIdempotencyKey } from '../utils/idempotencyKey';
import { refusalReason } from '../utils/refusalReason';
import type { FameOrderTerms } from '../types/fameOrder';
import {
    FameOrderFields, readFameOrderTerms, validateFameOrderTerms,
    readFameOrderAcknowledgements, type FameOrderAcknowledgements,
} from './fame/FameOrderFields';
import { FameOrderTermsDetails } from './fame/FameOrderTermsDetails';
import type { LngOrderTerms } from '../types/lngOrder';
import {
    LngOrderFields, readLngOrderTerms, validateLngOrderTerms,
    readLngOrderAcknowledgements, type LngOrderAcknowledgements,
} from './lng/LngOrderFields';
import { LngOrderTermsDetails } from './lng/LngOrderTermsDetails';
import { useAbilityDenial } from '../hooks/useAbilityDenial';
import { AbilityDenialNote } from './ui/AbilityDenialNote';
import { PLACE_ORDER_ABILITY } from '../types/abilities';

interface OrderPlaceModalProps {
    isOpen: boolean;
    onClose: () => void;
    side: 'BID' | 'ASK';
    prefillFuelType?: string;
    prefillRegion?: string;
    prefillMarketProduct?: MarketProduct;
    prefillDeliveryPointId?: string;
    prefillAvailabilityWindow?: AvailabilityWindow;
    prefillPrice?: number;
    prefillQuantity?: number;
}

interface OrderFormData {
    product_id: string;
    delivery_point_id: string;
    quantity_mt: number;
    price_per_mt_usd: number;
    availability_window: string;
    certification_scheme: string;
    certifications: string[];
    certification_declared: boolean;
    specification_standard: string;
    carbon_intensity_method: string;
    msds_available: boolean;
    carbon_intensity_gco2_mj: number;
    feedstock: string;
    origin: string;
    expiry_type: 'GTC' | 'date';
    expiry_date: string;
}

const QUANTITY_PRESETS = [
    { label: '500 MT', value: 500 },
    { label: '1,000 MT', value: 1_000 },
    { label: '2,500 MT', value: 2_500 },
    { label: '5,000 MT', value: 5_000 },
];

const MAX_ORDER_QUANTITY_MT = 100_000;
const MAX_ORDER_PRICE_PER_MT_USD = 1_000_000;
const hasAtMostTwoDecimalPlaces = (value: number) => (
    Math.abs(value * 100 - Math.round(value * 100)) < 1e-8
);

const CERTIFICATION_SCHEME_OPTIONS = [
    { value: 'ISCC EU', label: 'ISCC EU', descriptionKey: 'orderPlaceModal.certification.ISCC_EU' },
    { value: 'ISCC PLUS', label: 'ISCC PLUS', descriptionKey: 'orderPlaceModal.certification.ISCC_PLUS' },
    { value: 'REDcert EU', label: 'REDcert EU', descriptionKey: 'orderPlaceModal.certification.REDcert_EU' },
];

const DELIVERY_POINT_REGION_KEYS: Record<string, string> = {
    asia: 'orderPlaceModal.region.asia',
    europe: 'orderPlaceModal.region.europe',
    americas: 'orderPlaceModal.region.americas',
};

const getB100DeliveryPoints = (product: Product | undefined, points: DeliveryPoint[]) => points.filter(point => (
    point.is_active
    && point.name.trim().toLowerCase() === 'singapore'
    && product?.available_delivery_point_ids?.includes(point.id)
));

/**
 * Bio-LNG is restricted to the lanes the catalog grants it (Rotterdam at first).
 * A product without a lane list offers no point, so the form stays fail-closed.
 */
const getProductLaneDeliveryPoints = (product: Product | undefined, points: DeliveryPoint[]) => points.filter(point => (
    point.is_active && (product?.available_delivery_point_ids ?? []).includes(point.id)
));

type ModalState = 'form' | 'reviewing' | 'support_confirmation' | 'submitting' | 'success' | 'demo_complete' | 'auto_matched' | 'outcome_unknown' | 'error';

interface OrderSnapshot {
    payload: Record<string, any>;
    productName: string;
    deliveryPointName: string;
    availabilityWindow: string;
    quantityMt: number;
    pricePerMtUsd: number;
    expiresAt?: string;
    authGeneration: number;
    supportContextId: string | null;
    reviewDetails: Array<{ label: string; value: string }>;
}

interface SubmissionRequest {
    payload: Record<string, any>;
    draftSignature: string;
    confirmation?: MarketSupportConfirmation;
}

function createInitialFormData(
    side: 'BID' | 'ASK',
    prefillPrice?: number,
    prefillAvailabilityWindow?: AvailabilityWindow,
    prefillQuantity?: number,
): OrderFormData {
    return {
        product_id: '',
        delivery_point_id: '',
        quantity_mt: prefillQuantity && prefillQuantity > 0 ? prefillQuantity : 1_000,
        price_per_mt_usd: prefillPrice && prefillPrice > 0 ? prefillPrice : 0,
        availability_window: prefillAvailabilityWindow || SPOT_WINDOW,
        certification_scheme: side === 'BID' ? '' : CERTIFICATION_SCHEME_OPTIONS[0].value,
        certifications: [],
        certification_declared: false,
        specification_standard: '',
        carbon_intensity_method: '',
        msds_available: false,
        carbon_intensity_gco2_mj: 0,
        feedstock: '',
        origin: '',
        expiry_type: 'GTC',
        expiry_date: '',
    };
}

export const OrderPlaceModal: React.FC<OrderPlaceModalProps> = ({
    isOpen,
    onClose,
    side,
    prefillFuelType,
    prefillRegion,
    prefillMarketProduct,
    prefillDeliveryPointId,
    prefillAvailabilityWindow,
    prefillPrice,
    prefillQuantity,
}) => {
    const dialogRef = useRef<HTMLDivElement>(null);
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const onCloseRef = useRef(onClose);
    const trackedOpen = useRef(false);
    const focusFormAfterReviewRef = useRef(false);
    const { t, ready } = useNamespace('trading');
    const { t: tRfq, ready: rfqReady } = useNamespace('rfq');
    const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
    const b100Requested = prefillMarketProduct === 'UCOME_B100'
        || /^(FAME|UCOME(?:[ _-]B100)?)$/i.test(prefillFuelType?.trim() ?? '');
    const { context: marketSupportContext } = useMarketSupport();
    // Server rule for placing this side. Null when unknown, allowed, or while acting
    // for a customer in an assisted context (the server then judges that organization).
    const placeDenial = useAbilityDenial(PLACE_ORDER_ABILITY[side]);
    // An administrator account may walk through the whole journey to demo it to
    // prospects. Nothing is sent: the final confirm shows a demo result instead
    // of calling the API, and the server would refuse the order anyway.
    const isAdminDemo = placeDenial?.reasonCode === 'ADMIN_CANNOT_EXECUTE';
    const submitDenial = isAdminDemo ? null : placeDenial;
    const [products, setProducts] = useState<Product[]>([]);
    const [deliveryPoints, setDeliveryPoints] = useState<DeliveryPoint[]>([]);
    const [catalogLoading, setCatalogLoading] = useState(false);
    const [advancedOpen, setAdvancedOpen] = useState(side === 'ASK');

    const [formData, setFormData] = useState<OrderFormData>(() => createInitialFormData(side, prefillPrice, prefillAvailabilityWindow, prefillQuantity));

    const [modalState, setModalState] = useState<ModalState>('form');
    // The entrance runs once per opening, also when a later step mounts the dialog again.
    const [entered, setEntered] = useState(false);
    const [errorMessage, setErrorMessage] = useState('');
    const [kycBlocked, setKycBlocked] = useState(false);
    const [matchResult, setMatchResult] = useState<any>(null);
    const submissionRef = useRef<SubmissionRequest | null>(null);
    const fameDraftRef = useRef<{ terms: FameOrderTerms; acknowledgements: FameOrderAcknowledgements } | null>(null);
    const lngDraftRef = useRef<{ terms: LngOrderTerms; acknowledgements: LngOrderAcknowledgements } | null>(null);
    const submissionInFlightRef = useRef(false);
    const supportRequestRef = useRef<{ payload: Record<string, any>; confirmation?: MarketSupportConfirmation } | null>(null);
    const [supportDraft, setSupportDraft] = useState<MarketSupportDraftSummary | null>(null);
    const [orderSnapshot, setOrderSnapshot] = useState<OrderSnapshot | null>(null);

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    const handleClose = useCallback(() => {
        if (submissionInFlightRef.current) return;
        setModalState('form');
        setErrorMessage('');
        setKycBlocked(false);
        setMatchResult(null);
        submissionRef.current = null;
        fameDraftRef.current = null;
        lngDraftRef.current = null;
        submissionInFlightRef.current = false;
        supportRequestRef.current = null;
        setSupportDraft(null);
        setOrderSnapshot(null);
        setAdvancedOpen(side === 'ASK');
        onCloseRef.current();
    }, [side]);

    useEffect(() => {
        if (!isOpen) return;

        const preserveSubmission = submissionInFlightRef.current || submissionRef.current !== null;
        if (!preserveSubmission) {
            const initialForm = createInitialFormData(side, prefillPrice, prefillAvailabilityWindow, prefillQuantity);
            setFormData(initialForm);
            setModalState('form');
            setErrorMessage('');
            setKycBlocked(false);
            setMatchResult(null);
            submissionRef.current = null;
            fameDraftRef.current = null;
            lngDraftRef.current = null;
            supportRequestRef.current = null;
            setSupportDraft(null);
            setOrderSnapshot(null);
            setAdvancedOpen(side === 'ASK');
        }

        setCatalogLoading(true);
        let cancelled = false;
        Promise.all([
            api.catalog.products().catch(() => [] as Product[]),
            api.catalog.deliveryPoints().catch(() => [] as DeliveryPoint[]),
        ]).then(([prods, dps]) => {
            if (cancelled) return;
            const activeProds = prods.filter(product => isOrderbookProduct(product));
            const activeDps = dps.filter(d => d.is_active && isApprovedTradingPortName(d.name));
            setProducts(activeProds);
            setDeliveryPoints(activeDps);

            const matchedProduct = activeProds.find((product) => (
                (prefillMarketProduct && product.market_product === prefillMarketProduct)
                || (!prefillMarketProduct && prefillFuelType && (
                    product.fuel_type.toLowerCase() === prefillFuelType.toLowerCase()
                    || product.name.toLowerCase().includes(prefillFuelType.toLowerCase())
                ))
            )) ?? (!prefillMarketProduct && !prefillFuelType && !b100Requested ? activeProds[0] : undefined);

            const eligiblePoints = matchedProduct?.market_product === 'UCOME_B100'
                ? getB100DeliveryPoints(matchedProduct, activeDps)
                : activeDps;
            const matchedDeliveryPoint = eligiblePoints.find((point) => (
                (prefillDeliveryPointId && point.id === prefillDeliveryPointId)
                || (!prefillDeliveryPointId && prefillRegion && (
                    point.region.toLowerCase().includes(prefillRegion.toLowerCase())
                    || point.name.toLowerCase().includes(prefillRegion.toLowerCase())
                ))
            )) ?? (!prefillDeliveryPointId && !prefillRegion ? eligiblePoints[0] : undefined);

            setFormData((prev) => ({
                ...prev,
                product_id: matchedProduct?.id ?? '',
                specification_standard: getBiofuelSpecification(matchedProduct?.market_product) ?? '',
                carbon_intensity_gco2_mj: getBiofuelSpecification(matchedProduct?.market_product) ? NaN : prev.carbon_intensity_gco2_mj,
                delivery_point_id: matchedDeliveryPoint?.id ?? '',
                availability_window: prefillAvailabilityWindow || prev.availability_window,
            }));
        }).finally(() => {
            if (!cancelled) setCatalogLoading(false);
        });
        return () => { cancelled = true; };
    }, [
        isOpen,
        side,
        prefillPrice,
    prefillQuantity,
        prefillAvailabilityWindow,
        prefillMarketProduct,
        prefillFuelType,
        prefillDeliveryPointId,
        prefillRegion,
        b100Requested,
        marketSupportContext,
    ]);

    const selectedProduct = products.find(p => p.id === formData.product_id);
    const selectedDeliveryPoint = deliveryPoints.find(d => d.id === formData.delivery_point_id);
    const biofuelSpecification = getBiofuelSpecification(selectedProduct?.market_product);
    const biofuelKey = selectedProduct?.market_product === 'B100' ? 'b100' : 'b30';
    const isFameOrder = selectedProduct?.market_product === 'UCOME_B100';
    const isLngOrder = selectedProduct?.market_product === 'BIO_LNG';
    const executionUnavailable = b100Requested && !catalogLoading && !selectedProduct;
    const namespacesReady = ready && (!(b100Requested || isFameOrder) || rfqReady);
    const availableDeliveryPoints = useMemo(() => isFameOrder
        ? getB100DeliveryPoints(selectedProduct, deliveryPoints)
        : isLngOrder
            ? getProductLaneDeliveryPoints(selectedProduct, deliveryPoints)
            : deliveryPoints, [deliveryPoints, isFameOrder, isLngOrder, selectedProduct]);

    useEffect(() => {
        if ((!isFameOrder && !isLngOrder) || catalogLoading) return;
        if (availableDeliveryPoints.some(point => point.id === formData.delivery_point_id)) return;
        setFormData(previous => ({ ...previous, delivery_point_id: availableDeliveryPoints[0]?.id ?? '' }));
    }, [availableDeliveryPoints, catalogLoading, formData.delivery_point_id, isFameOrder, isLngOrder]);
    const getDeliveryPointRegionLabel = (region: string) => {
        const key = DELIVERY_POINT_REGION_KEYS[region.trim().toLowerCase()];
        if (key) return t(key);
        return locale.startsWith('zh') ? t('orderPlaceModal.region.unknown') : region;
    };
    const availabilityOptions = useMemo(() => getAvailabilityWindowOptions({
        timeZone: selectedDeliveryPoint?.timezone || 'UTC',
        locale,
    }), [locale, selectedDeliveryPoint?.timezone]);
    const availabilitySummary = getAvailabilityWindowSummary(formData.availability_window, availabilityOptions, locale);

    useEffect(() => {
        if (!isOpen || !selectedProduct?.market_product || !selectedDeliveryPoint || !formData.availability_window) return;
        if (trackedOpen.current) return;
        trackedOpen.current = true;
        analytics.track('order_form_opened', {
            product: selectedProduct.market_product,
            delivery_point: selectedDeliveryPoint.id,
            window: formData.availability_window,
            side,
        });
    }, [formData.availability_window, isOpen, selectedDeliveryPoint, selectedProduct?.market_product, side]);

    useEffect(() => {
        if (isOpen) return;
        trackedOpen.current = false;
        setEntered(false);
    }, [isOpen]);

    const supportConfirmationOpen = modalState === 'support_confirmation';
    useEffect(() => {
        if (!isOpen || !namespacesReady || supportConfirmationOpen) return;
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const focusableSelector = 'button:not([disabled]):not([aria-hidden="true"]), input:not([disabled]):not([aria-hidden="true"]), select:not([disabled]):not([aria-hidden="true"]), textarea:not([disabled]):not([aria-hidden="true"]), a[href]:not([aria-hidden="true"]), [tabindex]:not([tabindex="-1"]):not([aria-hidden="true"])';
        const getFocusable = () => Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(focusableSelector) ?? [])
            .filter((element) => !element.hidden && !element.closest('[hidden]'));
        getFocusable()[0]?.focus();
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented && event.key === 'Escape') return;
            if (event.key === 'Escape' && !submissionInFlightRef.current) {
                event.preventDefault();
                handleClose();
                return;
            }
            if (event.key !== 'Tab') return;
            const focusable = getFocusable();
            if (!focusable.length) {
                event.preventDefault();
                dialogRef.current?.focus();
                return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
            previousFocusRef.current?.focus();
        };
    }, [handleClose, isOpen, namespacesReady, supportConfirmationOpen]);

    useEffect(() => {
        if (isOpen && ['reviewing', 'submitting', 'success', 'demo_complete', 'auto_matched', 'outcome_unknown', 'error'].includes(modalState)) {
            dialogRef.current?.focus();
        }
    }, [isOpen, modalState]);

    useEffect(() => {
        if (!isOpen || modalState !== 'form' || !focusFormAfterReviewRef.current) return;
        focusFormAfterReviewRef.current = false;
        dialogRef.current?.querySelector<HTMLElement>(
            '[data-tour="order-modal-core-fields"] button:not([disabled]), #order-quantity:not([disabled])'
        )?.focus();
    }, [isOpen, modalState]);

    const handleChange = (field: keyof OrderFormData, value: string | number | boolean | string[]) => {
        if (field === 'product_id') {
            fameDraftRef.current = null;
            lngDraftRef.current = null;
            const nextProduct = products.find(product => product.id === value);
            if (biofuelSpecification || getBiofuelSpecification(nextProduct?.market_product)) {
                setFormData(previous => ({ ...previous, product_id: String(value),
                    specification_standard: getBiofuelSpecification(nextProduct?.market_product) ?? '',
                    carbon_intensity_method: '', carbon_intensity_gco2_mj: NaN,
                    certification_declared: false, msds_available: false, feedstock: '', origin: '',
                }));
                return;
            }
        }
        setFormData(prev => ({ ...prev, [field]: value }));
    };

    const toggleBidCertification = (scheme: string) => {
        setFormData((prev) => {
            const certifications = prev.certifications.includes(scheme)
                ? prev.certifications.filter((item) => item !== scheme)
                : [...prev.certifications, scheme];
            return {
                ...prev,
                certifications,
            };
        });
    };

    const clearBidCertificationPreferences = () => {
        setFormData((prev) => ({
            ...prev,
            certifications: [],
        }));
    };

    useEffect(() => {
        if (!availabilityOptions.some(option => option.value === formData.availability_window)) {
            setFormData(prev => ({ ...prev, availability_window: availabilityOptions[0]?.value ?? SPOT_WINDOW }));
        }
    }, [availabilityOptions, formData.availability_window]);

    const buildSupportDraft = useCallback((): MarketSupportDraftSummary => ({
        side,
        fameTerms: isFameOrder ? fameDraftRef.current?.terms : undefined,
        lngTerms: isLngOrder ? lngDraftRef.current?.terms : undefined,
        product: biofuelSpecification ? `${selectedProduct?.market_product} · ${t(`${biofuelKey}.contract`)}` : selectedProduct?.name || formData.product_id,
        deliveryPoint: selectedDeliveryPoint?.name || formData.delivery_point_id,
        availabilityWindow: formData.availability_window,
        quantityMt: formData.quantity_mt,
        pricePerMtUsd: formData.price_per_mt_usd,
        expiresAt: formData.expiry_type === 'date' && formData.expiry_date
            ? new Date(formData.expiry_date + 'T23:59:59Z').toISOString()
            : '',
        certificationScheme: formData.certification_scheme.trim(),
        specificationStandard: formData.specification_standard.trim(),
        msdsAvailable: formData.msds_available,
        carbonIntensity: formData.carbon_intensity_gco2_mj,
        carbonIntensityMethod: biofuelSpecification ? formData.carbon_intensity_method.trim() : t('orderPlaceModal.carbonIntensityMethod.supplierDeclaration'),
        feedstock: formData.feedstock.trim(),
        origin: formData.origin.trim(),
    }), [formData, selectedDeliveryPoint, selectedProduct, side, t, isFameOrder, isLngOrder, biofuelSpecification, biofuelKey]);

    const backFromSupportConfirmation = useCallback(() => {
        setSupportDraft(null);
        setOrderSnapshot(null);
        submissionRef.current = null;
        supportRequestRef.current = null;
        setModalState('form');
    }, []);

    if (!isOpen || !namespacesReady) return null;

    const catalogMinimumQuantityMt = selectedProduct?.min_lot_size;
    const hasValidCatalogMinimum = typeof catalogMinimumQuantityMt === 'number'
        && Number.isFinite(catalogMinimumQuantityMt)
        && catalogMinimumQuantityMt > 0;
    // `min_lot_size` already crossed the catalog boundary as a number.
    const minimumQuantityMt = hasValidCatalogMinimum ? catalogMinimumQuantityMt : NaN;
    const expiryTimestamp = formData.expiry_type === 'date' && formData.expiry_date
        ? Date.parse(`${formData.expiry_date}T23:59:59Z`)
        : NaN;
    const hasValidExpiry = formData.expiry_type === 'GTC'
        || (Number.isFinite(expiryTimestamp) && expiryTimestamp > Date.now());
    const quantityAboveLimits = formData.quantity_mt > MAX_ORDER_QUANTITY_MT || !hasAtMostTwoDecimalPlaces(formData.quantity_mt);
    const quantityValidationMessage = selectedProduct && !hasValidCatalogMinimum
        ? t('orderPlaceModal.validation.catalogMinimumUnavailable')
        : selectedProduct && formData.quantity_mt < minimumQuantityMt
            ? t('orderPlaceModal.validation.minQuantity', { quantity: minimumQuantityMt.toLocaleString(locale) })
            : quantityAboveLimits
                ? t('orderPlaceModal.validation.maxQuantity', { max: MAX_ORDER_QUANTITY_MT.toLocaleString(locale) })
                : '';
    const expiryValidationMessage = formData.expiry_type === 'date'
        ? !formData.expiry_date
            ? t('orderPlaceModal.validation.expiryRequired')
            : !hasValidExpiry
                ? t('orderPlaceModal.validation.expiryFuture')
                : ''
        : '';
    const priceIsValid = Number.isFinite(formData.price_per_mt_usd)
        && formData.price_per_mt_usd > 0
        && formData.price_per_mt_usd <= MAX_ORDER_PRICE_PER_MT_USD
        && hasAtMostTwoDecimalPlaces(formData.price_per_mt_usd);
    // An empty price is only missing; a wrong one gets its own message.
    const priceValidationMessage = formData.price_per_mt_usd !== 0 && !priceIsValid
        ? t('orderPlaceModal.validation.price', { max: MAX_ORDER_PRICE_PER_MT_USD.toLocaleString(locale) })
        : '';
    // The one list that decides whether the order can go on, so the hint always
    // names what blocks the button.
    const requirements: Array<[label: string, met: boolean]> = [
        // Without a catalog minimum only another product can go on.
        ['orderPlaceModal.label.product', Boolean(selectedProduct && isOrderbookProduct(selectedProduct)) && hasValidCatalogMinimum],
        ['orderPlaceModal.label.deliveryPoint', Boolean(selectedDeliveryPoint)
            && ((!isFameOrder && !isLngOrder) || availableDeliveryPoints.some(point => point.id === formData.delivery_point_id))],
        ['orderPlaceModal.label.quantity', Number.isFinite(formData.quantity_mt) && formData.quantity_mt > 0
            && !(formData.quantity_mt < minimumQuantityMt) && !quantityAboveLimits],
        ['orderPlaceModal.label.price', priceIsValid],
    ];
    if (side === 'ASK' && !isFameOrder && !isLngOrder) {
        const carbonIntensity = formData.carbon_intensity_gco2_mj;
        requirements.push(
            ['orderPlaceModal.label.certificationScheme', formData.certification_scheme.trim() !== ''],
            ['orderPlaceModal.label.certificationDeclared', formData.certification_declared],
            ['orderPlaceModal.label.specificationStandard', biofuelSpecification
                ? formData.specification_standard === biofuelSpecification
                : formData.specification_standard.trim() !== ''],
            [biofuelSpecification ? `${biofuelKey}.wholeBlendCiLabel` : 'orderPlaceModal.label.carbonIntensity', biofuelSpecification
                ? Number.isFinite(carbonIntensity) && carbonIntensity >= 0
                : carbonIntensity > 0],
            [`${biofuelKey}.carbonIntensityMethodLabel`, !biofuelSpecification || formData.carbon_intensity_method.trim() !== ''],
            ['orderPlaceModal.label.feedstock', formData.feedstock.trim() !== ''],
            ['orderPlaceModal.label.origin', formData.origin.trim() !== ''],
            ['orderPlaceModal.label.msdsAvailable', formData.msds_available],
        );
    }
    requirements.push(['orderPlaceModal.label.expiry', hasValidExpiry]);
    const missing = requirements.filter(([, met]) => !met).map(([label]) => t(label));
    const isValid = !executionUnavailable && missing.length === 0;
    const missingHint = isValid || submitDenial || modalState === 'submitting'
        ? ''
        : catalogLoading && !selectedProduct
            ? t('orderPlaceModal.loading.products')
            : t('orderPlaceModal.validation.missing', { items: missing.join(locale.startsWith('zh') ? '、' : ', ') });

    const buildOrderPayload = (supportConfirmation?: MarketSupportConfirmation): Record<string, any> => {
        const payload: Record<string, any> = {
            side,
            product_id: formData.product_id,
            delivery_point_id: formData.delivery_point_id,
            quantity_mt: formData.quantity_mt,
            price_per_mt_usd: formData.price_per_mt_usd,
            availability_window: formData.availability_window,
            is_anonymous: true,
        };
        if (isFameOrder && fameDraftRef.current) {
            payload.fame_terms = fameDraftRef.current.terms;
            if (side === 'ASK') Object.assign(payload, fameDraftRef.current.acknowledgements);
        } else if (isLngOrder && lngDraftRef.current) {
            // The server derives the generic ASK metadata from these terms; only
            // the MSDS acknowledgement is a separate, required declaration.
            payload.lng_terms = lngDraftRef.current.terms;
            if (side === 'ASK') Object.assign(payload, lngDraftRef.current.acknowledgements);
        } else {
            if (side === 'BID' && formData.certifications.length > 0) payload.certifications = formData.certifications;
            if (formData.certification_scheme.trim()) payload.certification_scheme = formData.certification_scheme.trim();
            if (side === 'ASK') {
                payload.certification_declared = formData.certification_declared;
                payload.certifications = [formData.certification_scheme.trim()];
                payload.specification_standard = formData.specification_standard.trim();
                payload.msds_available = formData.msds_available;
                payload.carbon_intensity_gco2_mj = formData.carbon_intensity_gco2_mj;
                if (biofuelSpecification) payload.carbon_intensity_method = formData.carbon_intensity_method.trim();
                payload.feedstock = formData.feedstock.trim();
                payload.origin = formData.origin.trim();
            }
        }
        if (formData.expiry_type === 'date' && formData.expiry_date) {
            payload.expires_at = new Date(formData.expiry_date + 'T23:59:59Z').toISOString();
        }
        if (supportConfirmation) payload.support_confirmation = supportConfirmation;
        return payload;
    };

    const buildOrderSnapshot = (): OrderSnapshot => {
        // Copy the JSON request so FAME declarations and assisted-session state cannot alter reviewed terms.
        const payload = JSON.parse(JSON.stringify(buildOrderPayload())) as Record<string, any>;
        const reviewDetails: Array<{ label: string; value: string }> = [];
        const addReviewDetail = (label: string, value: unknown) => {
            if (typeof value === 'string' && value.trim()) reviewDetails.push({ label, value: value.trim() });
        };
        if (payload.side === 'BID' && !payload.fame_terms && !payload.lng_terms) {
            const certificationPreference = Array.isArray(payload.certifications) && payload.certifications.length > 0
                ? payload.certifications.join(', ')
                : t('orderPlaceModal.option.anyCertifiedScheme');
            addReviewDetail(t('orderPlaceModal.label.certificationScheme'), certificationPreference);
        }
        if (payload.side === 'ASK') {
            addReviewDetail(t('orderPlaceModal.label.certificationScheme'), payload.certification_scheme);
            if (payload.certification_declared === true) {
                addReviewDetail(t('orderPlaceModal.label.certificationDeclared'), t('orderPlaceModal.review.confirmed'));
            }
            addReviewDetail(t('orderPlaceModal.label.specificationStandard'), payload.specification_standard);
            if (payload.msds_available === true) {
                addReviewDetail(t('orderPlaceModal.label.msdsAvailable'), t('orderPlaceModal.review.confirmed'));
            }
            if (typeof payload.carbon_intensity_gco2_mj === 'number') {
                addReviewDetail(t('orderPlaceModal.label.carbonIntensity'), `${payload.carbon_intensity_gco2_mj} gCO₂e/MJ`);
            }
            addReviewDetail(t(`${biofuelKey}.carbonIntensityMethodLabel`), payload.carbon_intensity_method);
            addReviewDetail(t('orderPlaceModal.label.feedstock'), payload.feedstock);
            addReviewDetail(t('orderPlaceModal.label.origin'), payload.origin);
        }
        return {
            payload,
            productName: selectedProduct ? getProductDisplayName(selectedProduct) : formData.product_id,
            deliveryPointName: selectedDeliveryPoint?.name || formData.delivery_point_id,
            availabilityWindow: availabilitySummary,
            quantityMt: formData.quantity_mt,
            pricePerMtUsd: formData.price_per_mt_usd,
            expiresAt: typeof payload.expires_at === 'string' ? payload.expires_at : undefined,
            authGeneration: getAuthGeneration(),
            supportContextId: getMarketSupportContextId(),
            reviewDetails,
        };
    };

    const submitOrder = async (payload: Record<string, any>, supportConfirmation?: MarketSupportConfirmation) => {
        if (submissionInFlightRef.current || isAdminDemo) return;
        const submittedProduct = products.find(product => product.id === payload.product_id);
        const submittedDeliveryPoint = deliveryPoints.find(point => point.id === payload.delivery_point_id);
        if (!submittedProduct || !isOrderbookProduct(submittedProduct)) return;
        if (submittedProduct.market_product && submittedDeliveryPoint) {
            analytics.track('order_form_submitted', {
                product: submittedProduct.market_product,
                delivery_point: submittedDeliveryPoint.id,
                window: payload.availability_window,
                side: payload.side,
            });
        }

        setModalState('submitting');
        setErrorMessage('');
        setKycBlocked(false);
        submissionInFlightRef.current = true;
        let repeated = false;
        let request: SubmissionRequest | null = null;

        try {
            const currentPayload: Record<string, any> = {
                ...payload,
                ...(supportConfirmation ? { support_confirmation: supportConfirmation } : {}),
            };
            delete currentPayload.idempotency_key;
            const currentSignature = JSON.stringify(currentPayload);
            if (submissionRef.current?.draftSignature === currentSignature) request = submissionRef.current;
            repeated = request !== null;
            if (!request) {
                request = {
                    payload: { ...currentPayload, idempotency_key: createIdempotencyKey('order') },
                    draftSignature: currentSignature,
                    confirmation: supportConfirmation,
                };
                submissionRef.current = request;
                if (supportConfirmation) supportRequestRef.current = { payload: request.payload, confirmation: supportConfirmation };
            }

            const result = await api.orderbook.create(request.payload as any);

            if (result.trades && result.trades.length > 0) {
                setMatchResult(result);
                setModalState('auto_matched');
            } else {
                setModalState('success');
            }
        } catch (err: any) {
            // Only a server refusal proves that nothing was placed. A refused
            // repeat says nothing about the first attempt, so that stays unknown.
            if (repeated || (request && !(err instanceof ApiError))) {
                const refused = repeated && err instanceof ApiError;
                const reason = refusalReason(err);
                setKycBlocked(refused && isKycRequiredError(err));
                setErrorMessage(refused
                    ? t('orderPlaceModal.outcomeUnknown.retryRefused') + (reason && ` ${t('refusal.reason', { reason })}`)
                    : t('orderPlaceModal.outcomeUnknown.body'));
                setModalState('outcome_unknown');
            } else if (isKycRequiredError(err)) {
                // The notice below carries the reason and the /kyc link.
                setKycBlocked(true);
                setErrorMessage('');
                setModalState('error');
            } else {
                const reason = refusalReason(err);
                setErrorMessage(t('orderPlaceModal.error.fallback') + (reason && ` ${t('refusal.reason', { reason })}`));
                setModalState('error');
            }
        } finally {
            submissionInFlightRef.current = false;
        }
    };

    const requireUnchangedExecutionContext = ({
        allowElapsedExpiry = false,
    }: { allowElapsedExpiry?: boolean } = {}) => {
        if (!orderSnapshot) return false;
        const principalChanged = orderSnapshot.authGeneration !== getAuthGeneration();
        const currentContextId = marketSupportContext?.id ?? null;
        const supportContextChanged = orderSnapshot.supportContextId !== getMarketSupportContextId()
            || orderSnapshot.supportContextId !== currentContextId;
        const expiryElapsed = !allowElapsedExpiry
            && Boolean(orderSnapshot.expiresAt)
            && Date.parse(orderSnapshot.expiresAt as string) <= Date.now();
        if (!principalChanged && !supportContextChanged && !expiryElapsed) return true;
        focusFormAfterReviewRef.current = true;
        setOrderSnapshot(null);
        setSupportDraft(null);
        submissionRef.current = null;
        supportRequestRef.current = null;
        setErrorMessage(t(principalChanged
            ? 'orderPlaceModal.validation.principalChanged'
            : supportContextChanged
                ? 'orderPlaceModal.validation.supportContextChanged'
                : 'orderPlaceModal.validation.expiryFuture'));
        setModalState('form');
        return false;
    };

    const retrySubmission = () => {
        // The first request may have succeeded before its response became uncertain.
        // Replay its exact idempotency key even when the reviewed GTD has since elapsed.
        if (!requireUnchangedExecutionContext({ allowElapsedExpiry: true })) {
            setErrorMessage(previous => `${previous} ${t('orderPlaceModal.outcomeUnknown.notRetried')}`);
            return;
        }
        const request = submissionRef.current;
        if (request) void submitOrder(request.payload, request.confirmation);
    };

    const backFromReview = () => {
        focusFormAfterReviewRef.current = true;
        setOrderSnapshot(null);
        setSupportDraft(null);
        // The next submit is a new request with its own idempotency key.
        submissionRef.current = null;
        supportRequestRef.current = null;
        setErrorMessage('');
        setModalState('form');
    };

    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!isValid || submitDenial) return;
        if (isFameOrder) {
            const data = new FormData(e.currentTarget);
            const terms = readFameOrderTerms(data, side);
            const acknowledgements = readFameOrderAcknowledgements(data);
            const validationError = validateFameOrderTerms(terms)
                ?? (side === 'ASK' && (!acknowledgements.certification_declared || !acknowledgements.msds_available)
                    ? 'validation.orderAcknowledgements' : null);
            if (validationError) {
                setErrorMessage(tRfq(validationError));
                return;
            }
            fameDraftRef.current = { terms, acknowledgements };
        }
        if (isLngOrder) {
            const data = new FormData(e.currentTarget);
            const terms = readLngOrderTerms(data, side);
            const acknowledgements = readLngOrderAcknowledgements(data);
            const validationError = validateLngOrderTerms(terms)
                ?? (side === 'ASK' && !acknowledgements.msds_available ? 'lngTerms.validation.msdsRequired' : null);
            if (validationError) {
                setErrorMessage(t(validationError));
                return;
            }
            lngDraftRef.current = { terms, acknowledgements };
        }
        const snapshot = buildOrderSnapshot();
        if (snapshot.supportContextId !== (marketSupportContext?.id ?? null)) {
            setErrorMessage(t('orderPlaceModal.validation.supportContextChanged'));
            return;
        }
        setOrderSnapshot(snapshot);
        submissionRef.current = null;
        if (marketSupportContext) {
            supportRequestRef.current = { payload: snapshot.payload };
            setSupportDraft(buildSupportDraft());
            setModalState('support_confirmation');
            setErrorMessage('');
            return;
        }
        supportRequestRef.current = null;
        setErrorMessage('');
        setModalState('reviewing');
    };

    const handleSupportConfirm = async (confirmation: MarketSupportConfirmation) => {
        if (!requireUnchangedExecutionContext()) return;
        const payload = supportRequestRef.current?.payload;
        if (payload) await submitOrder(payload, confirmation);
    };

    const confirmReviewedOrder = async () => {
        if (!requireUnchangedExecutionContext()) return;
        if (isAdminDemo) {
            setModalState('demo_complete');
            return;
        }
        if (orderSnapshot) await submitOrder(orderSnapshot.payload);
    };

    const sideLabel = side === 'BID' ? t('side.bidNoun') : t('side.askNoun');
    const showOrderReview = Boolean(
        orderSnapshot
        && !supportRequestRef.current
        && (modalState === 'reviewing' || modalState === 'submitting')
    );

    const backdropMotion = entered ? '' : 'motion-backdrop';
    const dialogMotion = entered ? '' : 'motion-dialog';
    const handleEntered = (event: React.AnimationEvent) => {
        if (event.target === event.currentTarget) setEntered(true);
    };

    const inputClass = "w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-600 rounded-lg text-sm text-slate-900 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-[#5DADE2] focus:ring-1 focus:ring-[#5DADE2]";
    const labelClass = "block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase mb-1 leading-4";

    if (modalState === 'success' || modalState === 'demo_complete' || modalState === 'auto_matched' || modalState === 'outcome_unknown' || modalState === 'error') {
        return (
            <div className={`fixed inset-0 bg-slate-900/80 backdrop-blur-sm z-[100] flex items-center justify-center p-4 ${backdropMotion}`}>
                <div
                    ref={dialogRef}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="order-place-result-title"
                    tabIndex={-1}
                    onAnimationEnd={handleEntered}
                    className={`bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl max-w-md w-full overflow-hidden ${dialogMotion}`}
                >
                    <div className="p-8 text-center">
                        {modalState === 'error' || modalState === 'outcome_unknown' ? (
                            <>
                                <div className={`mx-auto w-16 h-16 rounded-full flex items-center justify-center mb-4 ${modalState === 'outcome_unknown' ? 'bg-amber-100 dark:bg-amber-900/30' : 'bg-red-100 dark:bg-red-900/30'}`}>
                                    <AlertTriangle size={32} className={modalState === 'outcome_unknown' ? 'text-amber-500' : 'text-red-500'} />
                                </div>
                                <h3 id="order-place-result-title" className="text-xl font-bold text-slate-900 dark:text-white mb-2">{t(modalState === 'outcome_unknown' ? 'orderPlaceModal.outcomeUnknown.title' : kycBlocked ? 'common:kycGate.blocked.title' : 'orderPlaceModal.error.title')}</h3>
                                {errorMessage && <p className="text-slate-500 dark:text-slate-400 text-sm mb-6">{errorMessage}</p>}
                                {kycBlocked && <KycRequiredNotice className="mb-4" />}
                                {modalState === 'outcome_unknown' && submissionRef.current && <button type="button" onClick={retrySubmission} className="mb-3 w-full rounded-lg border border-amber-500 px-3 py-2 text-sm font-bold text-amber-700 dark:text-amber-300">{t('orderPlaceModal.btn.retrySafely')}</button>}
                            </>
                        ) : modalState === 'demo_complete' ? (
                            <>
                                <div className="mx-auto w-16 h-16 rounded-full flex items-center justify-center mb-4 bg-amber-100 dark:bg-amber-900/30">
                                    <CheckCircle2 size={32} className="text-amber-500" />
                                </div>
                                <h3 id="order-place-result-title" className="text-xl font-bold text-slate-900 dark:text-white mb-2">
                                    {t('orderPlaceModal.demo.title', { side: sideLabel })}
                                </h3>
                                <p className="text-slate-500 dark:text-slate-400 text-sm mb-6" data-testid="order-place-demo-result">
                                    {t('orderPlaceModal.demo.body', {
                                        side: sideLabel,
                                        qty: orderSnapshot?.quantityMt.toLocaleString(locale) ?? '',
                                        product: orderSnapshot?.productName || t('orderPlaceModal.productFallback'),
                                        price: orderSnapshot?.pricePerMtUsd ?? '',
                                    })}
                                </p>
                            </>
                        ) : modalState === 'auto_matched' ? (
                            <>
                                <div className="motion-pulse mx-auto w-20 h-20 mb-5 rounded-full">
                                    <div className="w-20 h-20 rounded-full bg-gradient-to-br from-violet-500 to-fuchsia-500 flex items-center justify-center shadow-lg shadow-violet-500/30">
                                        <DrawnCheck size={40} className="text-white" />
                                    </div>
                                </div>
                                <h3 id="order-place-result-title" className="text-2xl font-extrabold text-slate-900 dark:text-white mb-1 tracking-tight">
                                    {t('orderPlaceModal.autoMatched.title')}
                                </h3>
                                <p className="text-violet-600 dark:text-violet-400 text-sm font-semibold mb-1">
                                    {t('orderPlaceModal.autoMatched.body', { side: sideLabel })}
                                </p>
                                <p className="text-slate-400 dark:text-slate-500 text-xs mb-5">
                                    {t('orderPlaceModal.autoMatched.makerPrice')}
                                </p>
                                {matchResult?.trades?.map((trade: any, i: number) => {
                                    // The create boundary converts a matched trade's
                                    // decimals; these use the shared display formats
                                    // (tracker decision 71).
                                    const totalValue = (trade.quantity_mt || 0) * (trade.price_per_mt_usd || 0);
                                    return (
                                        <div key={i} className="relative overflow-hidden bg-gradient-to-r from-violet-50 to-fuchsia-50 dark:from-violet-900/20 dark:to-fuchsia-900/20 border border-violet-200 dark:border-violet-700/50 rounded-xl p-5 text-left mb-3">
                                            <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-violet-200/40 dark:from-violet-600/10 to-transparent rounded-bl-full" />
                                            <div className="grid grid-cols-2 gap-3 relative">
                                                <div>
                                                    <div className="text-[11px] font-bold uppercase tracking-wider text-violet-400 dark:text-violet-500 mb-0.5">{t('orderPlaceModal.autoMatched.quantity')}</div>
                                                    <div className="text-lg font-extrabold text-slate-900 dark:text-white">{formatQuantity(trade.quantity_mt, locale)} <span className="text-sm font-medium text-slate-400">MT</span></div>
                                                </div>
                                                <div className="text-right">
                                                    <div className="text-[11px] font-bold uppercase tracking-wider text-violet-400 dark:text-violet-500 mb-0.5">{t('orderPlaceModal.autoMatched.price')}</div>
                                                    <div className="text-lg font-extrabold text-emerald-600 dark:text-emerald-400">${formatUsd(trade.price_per_mt_usd)}<span className="text-sm font-medium">/MT</span></div>
                                                </div>
                                            </div>
                                            <div className="mt-3 pt-3 border-t border-violet-200/60 dark:border-violet-700/30 flex justify-between items-center">
                                                <div>
                                                    <span className="text-[11px] font-bold uppercase tracking-wider text-violet-400 dark:text-violet-500">{t('orderPlaceModal.autoMatched.total')}</span>
                                                    <div className="text-base font-bold text-slate-800 dark:text-slate-200">${totalValue.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                                                </div>
                                                <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 dark:bg-emerald-900/30 border border-emerald-200 dark:border-emerald-700/50">
                                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 motion-safe:animate-pulse" />
                                                    <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400">{t('orderPlaceModal.autoMatched.confirmed')}</span>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                                <p className="text-xs text-slate-400 dark:text-slate-500 mt-2 mb-4">
                                    {t('orderPlaceModal.autoMatched.history')}
                                    {matchResult?.trades?.length > 0 && matchResult.trades[0].price_per_mt_usd !== orderSnapshot?.pricePerMtUsd && (
                                        <span className="block mt-1 text-emerald-600 dark:text-emerald-400 font-medium">
                                            {t(side === 'BID' ? 'orderPlaceModal.autoMatched.improvement.bid' : 'orderPlaceModal.autoMatched.improvement.ask', {
                                                price: matchResult.trades[0].price_per_mt_usd,
                                                requestedPrice: orderSnapshot?.pricePerMtUsd,
                                            })}
                                        </span>
                                    )}
                                </p>
                            </>
                        ) : (
                            <>
                                <div className={`motion-pulse mx-auto w-16 h-16 rounded-full flex items-center justify-center mb-4 ${side === 'BID' ? 'bg-emerald-100 dark:bg-emerald-900/30' : 'bg-blue-100 dark:bg-blue-900/30'}`}>
                                    <DrawnCheck size={32} className={side === 'BID' ? 'text-emerald-500' : 'text-blue-500'} />
                                </div>
                                <h3 id="order-place-result-title" className="text-xl font-bold text-slate-900 dark:text-white mb-2">
                                    {t('orderPlaceModal.success.title', { side: sideLabel })}
                                </h3>
                                <p className="text-slate-500 dark:text-slate-400 text-sm mb-6">
                                    {t('orderPlaceModal.success.body', {
                                        side: sideLabel,
                                        qty: orderSnapshot?.quantityMt.toLocaleString(locale) ?? '',
                                        product: orderSnapshot?.productName || t('orderPlaceModal.productFallback'),
                                        price: orderSnapshot?.pricePerMtUsd ?? '',
                                    })}
                                </p>
                            </>
                        )}
                        <div className="flex gap-3">
                            <button
                                type="button"
                                onClick={handleClose}
                                className={`w-full py-3 font-bold rounded-lg transition-colors ${modalState === 'error'
                                    ? 'border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
                                    : 'bg-[#334155] dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white'}`}
                            >
                                {t('orderPlaceModal.btn.close')}
                            </button>
                            {modalState === 'error' && (
                                <button type="button" onClick={backFromReview} className="w-full py-3 bg-[#334155] dark:bg-slate-600 hover:bg-slate-800 dark:hover:bg-slate-500 text-white font-bold rounded-lg transition-colors">
                                    {t('orderPlaceModal.btn.backToEdit')}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    if (modalState === 'support_confirmation' && marketSupportContext && supportDraft) {
        return (
            <MarketSupportFinalConfirmation
                organizationName={marketSupportContext.organization.name}
                supportReference={marketSupportContext.supportReference}
                draft={supportDraft}
                onBack={backFromSupportConfirmation}
                onConfirm={handleSupportConfirm}
            />
        );
    }

    return (
        <div className={`fixed inset-0 bg-slate-900/80 backdrop-blur-sm z-[100] flex items-center justify-center p-0 sm:p-4 ${backdropMotion}`}>
            <div
                ref={dialogRef}
                data-tour="order-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="order-place-modal-title"
                tabIndex={-1}
                onAnimationEnd={handleEntered}
                className={`bg-white dark:bg-slate-800 border-0 sm:border border-slate-200 dark:border-slate-700 rounded-none sm:rounded-2xl shadow-2xl max-w-2xl w-full max-h-[100dvh] sm:max-h-[85dvh] overflow-hidden flex flex-col ${dialogMotion}`}
            >
                <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between flex-shrink-0 bg-slate-50 dark:bg-slate-800">
                    <div>
                        <div className="flex items-center gap-3">
                            <h2 id="order-place-modal-title" className="text-xl font-bold text-slate-900 dark:text-slate-200 font-['Montserrat']">
                                {executionUnavailable ? tRfq('orderFields.unavailableTitle')
                                    : showOrderReview ? t('orderPlaceModal.review.title', { side: sideLabel })
                                    : t('orderPlaceModal.title', { side: sideLabel })}
                            </h2>
                            {!executionUnavailable && <span className={`px-2 py-0.5 text-xs font-bold rounded ${
                                side === 'BID'
                                    ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400'
                                    : 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400'
                            }`}>
                                {sideLabel}
                            </span>}
                        </div>
                        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                            {executionUnavailable ? tRfq('orderFields.unavailableBody')
                                : showOrderReview ? t('orderPlaceModal.review.subtitle')
                                : side === 'BID' ? t('orderPlaceModal.subtitle.bid') : t('orderPlaceModal.subtitle.ask')}
                        </p>
                    </div>
                    <button
                        type="button"
                        data-tour="order-modal-close"
                        onClick={handleClose}
                        disabled={modalState === 'submitting'}
                        className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
                        aria-label={t('orderPlaceModal.btn.close')}
                    >
                        <X size={24} />
                    </button>
                </div>

                {executionUnavailable ? (
                    <div className="p-5">
                        <Link to={UCOME_MARKETPLACE_PATH} onClick={handleClose} className="inline-flex rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
                            {tRfq('orderFields.unavailableAction')}
                        </Link>
                    </div>
                ) : showOrderReview && orderSnapshot ? (
                    <div className="min-h-0 flex flex-col bg-white dark:bg-slate-800">
                        <div className="flex-1 overflow-y-auto p-5 space-y-4">
                            <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                                <dl className="divide-y divide-slate-200 dark:divide-slate-700">
                                    {[
                                        [t('orderPlaceModal.review.product'), orderSnapshot.productName],
                                        [t('orderPlaceModal.review.deliveryPoint'), orderSnapshot.deliveryPointName],
                                        [t('orderPlaceModal.review.availability'), orderSnapshot.availabilityWindow],
                                        [t('orderPlaceModal.review.quantity'), `${orderSnapshot.quantityMt.toLocaleString(locale, { maximumFractionDigits: 2 })} MT`],
                                        [t('orderPlaceModal.review.price'), `USD ${orderSnapshot.pricePerMtUsd.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/MT`],
                                        [t('orderPlaceModal.review.total'), `USD ${(orderSnapshot.quantityMt * orderSnapshot.pricePerMtUsd).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`],
                                        [t('orderPlaceModal.review.timeInForce'), orderSnapshot.expiresAt
                                            ? formatOrderExpiry(orderSnapshot.expiresAt, locale, '', true)
                                            : t('orderPlaceModal.review.gtc')],
                                        ...orderSnapshot.reviewDetails.map(({ label, value }) => [label, value]),
                                    ].map(([label, value]) => (
                                        <div key={label} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-4 px-4 py-3">
                                            <dt className="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</dt>
                                            <dd className="text-sm font-semibold text-right text-slate-900 dark:text-slate-100 break-words">
                                                {value}
                                            </dd>
                                        </div>
                                    ))}
                                </dl>
                            </div>
                            {orderSnapshot.payload.fame_terms && (
                                <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                                    <FameOrderTermsDetails terms={orderSnapshot.payload.fame_terms as FameOrderTerms} />
                                </div>
                            )}
                            {orderSnapshot.payload.lng_terms && (
                                <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                                    <LngOrderTermsDetails terms={orderSnapshot.payload.lng_terms as LngOrderTerms} />
                                </div>
                            )}

                            <div data-tour="order-final-warning" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
                                <div className="flex items-start gap-2">
                                    <AlertTriangle size={18} className="mt-0.5 flex-shrink-0" />
                                    <div>
                                        <div className="font-bold">{t('orderPlaceModal.review.autoMatchTitle')}</div>
                                        <p className="mt-1 text-xs leading-5">{t('orderPlaceModal.review.autoMatchBody')}</p>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900/50 border-t border-slate-200 dark:border-slate-700 flex gap-3 flex-shrink-0 shadow-[0_-8px_24px_rgba(15,23,42,0.08)]">
                            <button
                                type="button"
                                onClick={backFromReview}
                                disabled={modalState === 'submitting'}
                                className="flex-1 py-2.5 bg-white dark:bg-slate-700 hover:bg-slate-50 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-600 font-bold text-sm rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                {t('orderPlaceModal.btn.backToEdit')}
                            </button>
                            <button
                                type="button"
                                data-tour="order-final-confirm-button"
                                onClick={() => { void confirmReviewedOrder(); }}
                                disabled={modalState === 'submitting' || submitDenial !== null}
                                title={submitDenial?.message}
                                className={`flex-1 py-2.5 font-bold text-sm rounded-lg transition-colors flex items-center justify-center gap-2 text-white disabled:cursor-not-allowed disabled:opacity-60 ${
                                    side === 'BID' ? 'bg-emerald-500 hover:bg-emerald-400' : 'bg-[#5DADE2] hover:bg-[#4394C8]'
                                }`}
                            >
                                {modalState === 'submitting' ? (
                                    <>
                                        <Loader2 className="animate-spin" size={18} />
                                        {t('orderPlaceModal.btn.placing', { side: sideLabel })}
                                    </>
                                ) : t('orderPlaceModal.btn.confirmPlace', { side: sideLabel })}
                            </button>
                        </div>
                    </div>
                ) : <form onSubmit={handleSubmit} className="min-h-0 flex flex-col bg-white dark:bg-slate-800">
                    <div className="flex-1 overflow-y-auto p-4 space-y-3">
                        {!isFameOrder && !isLngOrder && errorMessage && (
                            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">{errorMessage}</p>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" data-tour="order-modal-core-fields">
                            <div>
                                <label className={labelClass}>{t('orderPlaceModal.label.product')}</label>
                                {catalogLoading ? (
                                    <div className="flex items-center gap-2 px-4 py-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-600 rounded-lg">
                                        <Loader2 size={14} className="animate-spin text-slate-400" />
                                        <span className="text-sm text-slate-400">{t('orderPlaceModal.loading.products')}</span>
                                    </div>
                                ) : (
                                    <VerdaxisSelect
                                        ariaLabel={t('orderPlaceModal.aria.product')}
                                        value={formData.product_id}
                                        onChange={(value) => handleChange('product_id', value)}
                                        disabled={modalState === 'submitting'}
                                        options={products.map(product => ({
                                            value: product.id,
                                            label: getProductDisplayName(product),
                                            description: product.market_product ? formatMarketProduct(product.market_product) : undefined,
                                        }))}
                                        placeholder={t('orderPlaceModal.select.product')}
                                    />
                                )}
                            </div>
                            <div>
                                <label className={labelClass}>{t('orderPlaceModal.label.deliveryPoint')}</label>
                                {catalogLoading ? (
                                    <div className="flex items-center gap-2 px-4 py-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-600 rounded-lg">
                                        <Loader2 size={14} className="animate-spin text-slate-400" />
                                        <span className="text-sm text-slate-400">{t('orderPlaceModal.loading.generic')}</span>
                                    </div>
                                ) : (
                                    <VerdaxisSelect
                                        ariaLabel={t('orderPlaceModal.aria.deliveryPoint')}
                                        value={formData.delivery_point_id}
                                        onChange={(value) => handleChange('delivery_point_id', value)}
                                        disabled={modalState === 'submitting'}
                                        options={availableDeliveryPoints.map(point => ({
                                            value: point.id,
                                            label: point.name,
                                            description: getDeliveryPointRegionLabel(point.region),
                                        }))}
                                        placeholder={t('orderPlaceModal.select.deliveryPoint')}
                                    />
                                )}
                            </div>
                        </div>

                        {selectedProduct && (
                            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2">
                                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                                    <div>
                                        <span className="text-slate-400 dark:text-slate-500 uppercase font-bold">{t('orderPlaceModal.label.product')}</span>
                                        <div className="font-bold text-slate-700 dark:text-slate-200 mt-0.5">{getProductDisplayName(selectedProduct)}</div>
                                    </div>
                                    <div>
                                        <span className="text-slate-400 dark:text-slate-500 uppercase font-bold">{t('orderPlaceModal.label.marketProduct')}</span>
                                        <div className="font-bold text-slate-700 dark:text-slate-200 mt-0.5">{formatMarketProduct(selectedProduct.market_product)}</div>
                                    </div>
                                    <div>
                                        <span className="text-slate-400 dark:text-slate-500 uppercase font-bold">{t('orderPlaceModal.label.unit')}</span>
                                        <div className="font-bold text-slate-700 dark:text-slate-200 mt-0.5">{selectedProduct.unit}</div>
                                    </div>
                                    <div>
                                        <span className="text-slate-400 dark:text-slate-500 uppercase font-bold">{t('orderPlaceModal.label.minLot')}</span>
                                        <div className="font-bold text-slate-700 dark:text-slate-200 mt-0.5">
                                            {hasValidCatalogMinimum
                                                ? `${minimumQuantityMt.toLocaleString(locale)} MT`
                                                : t('orderPlaceModal.validation.catalogMinimumUnavailable')}
                                        </div>
                                    </div>
                                    {selectedDeliveryPoint && (
                                        <div>
                                            <span className="text-slate-400 dark:text-slate-500 uppercase font-bold">{t('orderPlaceModal.label.region')}</span>
                                            <div className="font-bold text-slate-700 dark:text-slate-200 mt-0.5">{getDeliveryPointRegionLabel(selectedDeliveryPoint.region)}</div>
                                        </div>
                                    )}
                                </div>
                                {(biofuelSpecification || selectedProduct.spec_description) && (
                                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 border-t border-slate-200 dark:border-slate-700 pt-2">
                                        {biofuelSpecification ? t(`${biofuelKey}.contract`) : locale.startsWith('zh')
                                            ? t('orderPlaceModal.productSpecifications.generic')
                                            : selectedProduct.spec_description}
                                    </p>
                                )}
                            </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <label htmlFor="order-quantity" className={labelClass}>{t('orderPlaceModal.label.quantity')}</label>
                                <div className="flex gap-2 flex-wrap mb-1">
                                    {QUANTITY_PRESETS.map(preset => (
                                        <button
                                            key={preset.value}
                                            type="button"
                                            disabled={modalState === 'submitting'}
                                            aria-pressed={formData.quantity_mt === preset.value}
                                            onClick={() => setFormData(prev => ({ ...prev, quantity_mt: preset.value }))}
                                            className={`inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-md border transition-colors ${
                                                formData.quantity_mt === preset.value
                                                    ? (side === 'BID'
                                                        ? 'bg-emerald-500 text-white border-emerald-500'
                                                        : 'bg-[#5DADE2] text-white border-[#5DADE2]')
                                                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-600 hover:border-slate-400'
                                            }`}
                                        >
                                            {formData.quantity_mt === preset.value && <Check size={12} aria-hidden="true" />}
                                            {preset.label}
                                        </button>
                                    ))}
                                </div>
                                <input
                                    id="order-quantity"
                                    type="number"
                                    disabled={modalState === 'submitting'}
                                    value={formData.quantity_mt || ''}
                                    onChange={(e) => handleChange('quantity_mt', parseFloat(e.target.value) || 0)}
                                    placeholder={selectedProduct
                                        ? hasValidCatalogMinimum
                                            ? t('orderPlaceModal.placeholder.minQuantity', { quantity: minimumQuantityMt.toLocaleString(locale) })
                                            : t('orderPlaceModal.validation.catalogMinimumUnavailable')
                                        : t('orderPlaceModal.placeholder.quantity')}
                                    min={hasValidCatalogMinimum ? minimumQuantityMt : undefined}
                                    max={MAX_ORDER_QUANTITY_MT}
                                    step={0.01}
                                    aria-invalid={Boolean(quantityValidationMessage)}
                                    aria-describedby={quantityValidationMessage ? 'order-quantity-error' : undefined}
                                    className={inputClass}
                                />
                                {quantityValidationMessage && (
                                    <p id="order-quantity-error" className="mt-1 text-xs text-red-600 dark:text-red-400">{quantityValidationMessage}</p>
                                )}
                            </div>
                            <div>
                                <label htmlFor="order-price" className={labelClass}>{t('orderPlaceModal.label.price')} <span className="normal-case font-normal text-slate-400">({t('orderPlaceModal.label.deliveredFob')})</span></label>
                                <input
                                    id="order-price"
                                    type="number"
                                    disabled={modalState === 'submitting'}
                                    value={formData.price_per_mt_usd || ''}
                                    onChange={(e) => handleChange('price_per_mt_usd', parseFloat(e.target.value) || 0)}
                                    placeholder={t('orderPlaceModal.placeholder.price')}
                                    min={0.01}
                                    max={MAX_ORDER_PRICE_PER_MT_USD}
                                    step={0.01}
                                    aria-invalid={Boolean(priceValidationMessage)}
                                    aria-describedby={priceValidationMessage ? 'order-price-error' : undefined}
                                    className={inputClass}
                                />
                                {priceValidationMessage && (
                                    <p id="order-price-error" className="mt-1 text-xs text-red-600 dark:text-red-400">{priceValidationMessage}</p>
                                )}
                            </div>
                        </div>

                        <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                            <button
                                type="button"
                                data-tour="order-modal-advanced-toggle"
                                aria-expanded={advancedOpen}
                                onClick={() => setAdvancedOpen(open => !open)}
                                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-900 flex items-center justify-between text-left"
                            >
                                <div>
                                    <div className="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                                        {t('orderPlaceModal.label.advanced')}
                                    </div>
                                    <div className="text-sm font-medium text-slate-700 dark:text-slate-200 mt-0.5">
                                        {t('orderPlaceModal.summary.availability', { value: availabilitySummary })}
                                    </div>
                                </div>
                                <ChevronDown
                                    size={18}
                                    className={`text-slate-400 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
                                />
                            </button>
                            {advancedOpen && (
                                <div className="p-4 space-y-4 bg-white dark:bg-slate-800 border-t border-slate-200 dark:border-slate-700" data-tour="order-modal-advanced-fields">
                                    <div>
                                        <label className={labelClass}>{t('orderPlaceModal.label.availability')}</label>
                                        <VerdaxisSelect
                                            ariaLabel={t('orderPlaceModal.aria.availability')}
                                            value={formData.availability_window}
                                            onChange={(value) => handleChange('availability_window', value)}
                                            options={availabilityOptions.map(option => ({ value: option.value, label: option.label }))}
                                        />
                                        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                                            {t('orderPlaceModal.helper.availability')}
                                        </p>
                                    </div>

                                    {!isFameOrder && !isLngOrder && <div>
                                        <label className={labelClass}>{t('orderPlaceModal.label.certificationScheme')}</label>
                                        {side === 'BID' ? (
                                            <div className="space-y-2">
                                                <label className="flex items-start gap-3 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2.5 bg-slate-50 dark:bg-slate-900">
                                                    <input
                                                        type="checkbox"
                                                        checked={formData.certifications.length === 0}
                                                        onChange={() => clearBidCertificationPreferences()}
                                                        aria-label={t('orderPlaceModal.option.anyCertifiedScheme')}
                                                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#5DADE2] focus:ring-[#5DADE2]"
                                                    />
                                                    <span>
                                                        <span className="block text-sm font-medium text-slate-700 dark:text-slate-200">
                                                            {t('orderPlaceModal.option.anyCertifiedScheme')}
                                                        </span>
                                                        <span className="block mt-1 text-xs text-slate-500 dark:text-slate-400">
                                                            {t('orderPlaceModal.helper.anyCertifiedScheme')}
                                                        </span>
                                                    </span>
                                                </label>
                                                {CERTIFICATION_SCHEME_OPTIONS.map((option) => (
                                                    <label key={option.value} className="flex items-start gap-3 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2.5 bg-white dark:bg-slate-800">
                                                        <input
                                                            type="checkbox"
                                                            checked={formData.certifications.includes(option.value)}
                                                            onChange={() => toggleBidCertification(option.value)}
                                                            aria-label={option.label}
                                                            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#5DADE2] focus:ring-[#5DADE2]"
                                                        />
                                                        <span>
                                                            <span className="block text-sm font-medium text-slate-700 dark:text-slate-200">
                                                                {option.label}
                                                            </span>
                                                            <span className="block mt-1 text-xs text-slate-500 dark:text-slate-400">
                                                                {t(option.descriptionKey)}
                                                            </span>
                                                        </span>
                                                    </label>
                                                ))}
                                            </div>
                                        ) : (
                                            <VerdaxisSelect
                                                ariaLabel={t('orderPlaceModal.label.certificationScheme')}
                                                value={formData.certification_scheme}
                                                onChange={(value) => handleChange('certification_scheme', value)}
                                                options={CERTIFICATION_SCHEME_OPTIONS}
                                            />
                                        )}
                                        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                                            {t('orderPlaceModal.helper.certificationScheme')}
                                        </p>
                                    </div>}

                                    {!isFameOrder && !isLngOrder && side === 'ASK' && (
                                        <div data-tour="order-modal-supplier-fields" className="space-y-4">
                                            <label className="flex items-start gap-3 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-3 bg-slate-50 dark:bg-slate-900">
                                                <input
                                                    type="checkbox"
                                                    checked={formData.certification_declared}
                                                    onChange={(event) => handleChange('certification_declared', event.target.checked)}
                                                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#5DADE2] focus:ring-[#5DADE2]"
                                                />
                                                <span>
                                                    <span className="block text-sm font-medium text-slate-700 dark:text-slate-200">
                                                        {t('orderPlaceModal.label.certificationDeclared')}
                                                    </span>
                                                    <span className="block mt-1 text-xs text-slate-500 dark:text-slate-400">
                                                        {t(biofuelSpecification ? `${biofuelKey}.documentsHelper` : 'orderPlaceModal.helper.certificationDeclared')}
                                                    </span>
                                                </span>
                                            </label>

                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                                <div>
                                                    <label htmlFor="order-specification-standard" className={labelClass}>{t('orderPlaceModal.label.specificationStandard')}</label>
                                                    <input
                                                        id="order-specification-standard"
                                                        readOnly={Boolean(biofuelSpecification)}
                                                        type="text"
                                                        value={formData.specification_standard}
                                                        onChange={(e) => handleChange('specification_standard', e.target.value)}
                                                        placeholder={t('orderPlaceModal.placeholder.standard')}
                                                        className={inputClass}
                                                    />
                                                </div>
                                                <div>
                                                    <label htmlFor="order-carbon-intensity" className={labelClass}>{t(biofuelSpecification ? `${biofuelKey}.wholeBlendCiLabel` : 'orderPlaceModal.label.carbonIntensity')}</label>
                                                    <input
                                                        id="order-carbon-intensity"
                                                        type="number"
                                                        value={biofuelSpecification ? (Number.isFinite(formData.carbon_intensity_gco2_mj) ? formData.carbon_intensity_gco2_mj : '') : formData.carbon_intensity_gco2_mj || ''}
                                                        onChange={(e) => handleChange('carbon_intensity_gco2_mj', biofuelSpecification ? parseFloat(e.target.value) : parseFloat(e.target.value) || 0)}
                                                        placeholder={t('orderPlaceModal.placeholder.carbonIntensity')}
                                                        min={0}
                                                        step={0.01}
                                                        className={inputClass}
                                                    />
                                                </div>
                                            </div>

                                            {biofuelSpecification && <div>
                                                <p className="mb-3 text-xs text-slate-500">{t(`${biofuelKey}.wholeBlendCiHelper`)}</p>
                                                <label htmlFor="order-carbon-intensity-method" className={labelClass}>{t(`${biofuelKey}.carbonIntensityMethodLabel`)}</label>
                                                <input id="order-carbon-intensity-method" type="text" className={inputClass}
                                                    value={formData.carbon_intensity_method}
                                                    onChange={event => handleChange('carbon_intensity_method', event.target.value)} />
                                            </div>}

                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                                <div>
                                                    <label htmlFor="order-feedstock" className={labelClass}>{t('orderPlaceModal.label.feedstock')}</label>
                                                    <input
                                                        id="order-feedstock"
                                                        type="text"
                                                        value={formData.feedstock}
                                                        onChange={(e) => handleChange('feedstock', e.target.value)}
                                                        placeholder={t('orderPlaceModal.placeholder.feedstock')}
                                                        className={inputClass}
                                                    />
                                                </div>
                                                <div>
                                                    <label htmlFor="order-origin" className={labelClass}>{t('orderPlaceModal.label.origin')}</label>
                                                    <input
                                                        id="order-origin"
                                                        type="text"
                                                        value={formData.origin}
                                                        onChange={(e) => handleChange('origin', e.target.value)}
                                                        placeholder={t('orderPlaceModal.placeholder.origin')}
                                                        className={inputClass}
                                                    />
                                                </div>
                                            </div>

                                            <label className="flex items-start gap-3 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-3 bg-slate-50 dark:bg-slate-900">
                                                <input
                                                    type="checkbox"
                                                    checked={formData.msds_available}
                                                    onChange={(event) => handleChange('msds_available', event.target.checked)}
                                                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#5DADE2] focus:ring-[#5DADE2]"
                                                />
                                                <span>
                                                    <span className="block text-sm font-medium text-slate-700 dark:text-slate-200">
                                                        {t('orderPlaceModal.label.msdsAvailable')}
                                                    </span>
                                                    <span className="block mt-1 text-xs text-slate-500 dark:text-slate-400">
                                                        {t(biofuelSpecification ? `${biofuelKey}.msdsHelper` : 'orderPlaceModal.helper.msdsAvailable')}
                                                    </span>
                                                </span>
                                            </label>
                                        </div>
                                    )}

                                    <div>
                                        <label htmlFor="order-expiry-date" className={labelClass}>{t('orderPlaceModal.label.expiry')}</label>
                                        <div className="flex gap-2 mb-2">
                                            <button
                                                type="button"
                                                aria-pressed={formData.expiry_type === 'GTC'}
                                                onClick={() => handleChange('expiry_type', 'GTC')}
                                                className={`inline-flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors flex-1 ${
                                                    formData.expiry_type === 'GTC'
                                                        ? side === 'BID'
                                                            ? 'bg-emerald-500 text-white border border-emerald-500'
                                                            : 'bg-[#5DADE2] text-white border border-[#5DADE2]'
                                                        : 'bg-white dark:bg-slate-900 text-slate-500 border border-slate-200 dark:border-slate-600 hover:border-slate-400'
                                                }`}
                                            >
                                                {formData.expiry_type === 'GTC' && <Check size={12} aria-hidden="true" />}
                                                {t('orderPlaceModal.expiry.gtc')}
                                            </button>
                                            <button
                                                type="button"
                                                aria-pressed={formData.expiry_type === 'date'}
                                                onClick={() => handleChange('expiry_type', 'date')}
                                                className={`inline-flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors flex-1 ${
                                                    formData.expiry_type === 'date'
                                                        ? side === 'BID'
                                                            ? 'bg-emerald-500 text-white border border-emerald-500'
                                                            : 'bg-[#5DADE2] text-white border border-[#5DADE2]'
                                                        : 'bg-white dark:bg-slate-900 text-slate-500 border border-slate-200 dark:border-slate-600 hover:border-slate-400'
                                                }`}
                                            >
                                                {formData.expiry_type === 'date' && <Check size={12} aria-hidden="true" />}
                                                {t('orderPlaceModal.expiry.date')}
                                            </button>
                                        </div>
                                        {formData.expiry_type === 'date' && (
                                            <input
                                                id="order-expiry-date"
                                                type="date"
                                                min={new Date().toISOString().slice(0, 10)}
                                                value={formData.expiry_date}
                                                onChange={(e) => handleChange('expiry_date', e.target.value)}
                                                aria-invalid={Boolean(expiryValidationMessage)}
                                                aria-describedby={expiryValidationMessage ? 'order-expiry-error' : undefined}
                                                className={inputClass}
                                            />
                                        )}
                                        {expiryValidationMessage && (
                                            <p id="order-expiry-error" className="mt-1 text-xs text-red-600 dark:text-red-400">{expiryValidationMessage}</p>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>

                        {isFameOrder && <FameOrderFields
                            key={`${formData.product_id}:${side}`}
                            side={side}
                            initial={fameDraftRef.current?.terms}
                            acknowledgements={fameDraftRef.current?.acknowledgements}
                            pending={modalState === 'submitting'}
                        />}
                        {isLngOrder && <LngOrderFields
                            key={`${formData.product_id}:${side}`}
                            side={side}
                            initial={lngDraftRef.current?.terms}
                            acknowledgements={lngDraftRef.current?.acknowledgements}
                            pending={modalState === 'submitting'}
                        />}

                        {formData.quantity_mt > 0 && formData.price_per_mt_usd > 0 && (
                            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2">
                                <div className="flex justify-between items-center">
                                    <span className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase">{t('orderPlaceModal.label.estimatedTotal')}</span>
                                    <span className="text-xl font-bold text-slate-800 dark:text-white">
                                        ${(formData.quantity_mt * formData.price_per_mt_usd).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                </div>
                                <div className="text-xs text-slate-400 dark:text-slate-500 text-right mt-1">
                                    {formData.quantity_mt.toLocaleString()} MT x ${formData.price_per_mt_usd}/MT
                                </div>
                            </div>
                        )}

                        <div className="rounded-md border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-900/20 px-3 py-2">
                            <p className="text-xs text-blue-700 dark:text-blue-300">
                                {side === 'BID' ? t('orderPlaceModal.info.bid') : t('orderPlaceModal.info.ask')}
                            </p>
                        </div>

                        {submitDenial && (
                            <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-500/40 dark:bg-amber-900/20">
                                <AbilityDenialNote denial={submitDenial} id="order-place-denial" />
                            </div>
                        )}
                        {isAdminDemo && (
                            <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-500/40 dark:bg-amber-900/20">
                                <p className="text-xs text-amber-800 dark:text-amber-300" data-testid="order-place-demo-notice">
                                    {t('orderPlaceModal.demo.notice')}
                                </p>
                            </div>
                        )}
                    </div>

                    <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900/50 border-t border-slate-200 dark:border-slate-700 flex-shrink-0 shadow-[0_-8px_24px_rgba(15,23,42,0.08)]">
                        {(isFameOrder || isLngOrder) && errorMessage && <p role="alert" className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">{errorMessage}</p>}
                        {/* Keeps its line when empty, so the buttons stay where they are. */}
                        <p id="order-place-missing" className="mb-2 min-h-4 text-xs text-slate-600 dark:text-slate-300">{missingHint}</p>
                        <div className="flex gap-3">
                            <button
                                type="button"
                                data-tour="order-modal-cancel"
                                onClick={handleClose}
                                disabled={modalState === 'submitting'}
                                className="flex-1 py-2.5 bg-white dark:bg-slate-700 hover:bg-slate-50 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-600 font-bold text-sm rounded-lg transition-colors"
                            >
                                {t('orderPlaceModal.btn.cancel')}
                            </button>
                            <button
                                type="submit"
                                data-tour="order-modal-submit-boundary"
                                disabled={!isValid || modalState === 'submitting' || submitDenial !== null}
                                title={submitDenial?.message}
                                aria-describedby={submitDenial ? 'order-place-denial' : missingHint ? 'order-place-missing' : undefined}
                                className={`flex-1 py-2.5 font-bold text-sm rounded-lg transition-colors flex items-center justify-center gap-2 ${
                                    isValid && modalState !== 'submitting' && !submitDenial
                                        ? side === 'BID'
                                            ? 'bg-emerald-500 hover:bg-emerald-400 text-white'
                                            : 'bg-[#5DADE2] hover:bg-[#4394C8] text-white'
                                        : 'bg-slate-200 dark:bg-slate-600 text-slate-400 cursor-not-allowed border border-slate-300 dark:border-transparent'
                                }`}
                            >
                                {modalState === 'submitting' ? (
                                    <>
                                        <Loader2 className="animate-spin" size={18} />
                                        {t('orderPlaceModal.btn.placing', { side: sideLabel })}
                                    </>
                                ) : (
                                    marketSupportContext
                                        ? t('orderPlaceModal.btn.place', { side: sideLabel })
                                        : t('orderPlaceModal.btn.review', { side: sideLabel })
                                )}
                            </button>
                        </div>
                    </div>
                </form>}
            </div>
        </div>
    );
};
