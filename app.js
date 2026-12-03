window.SCADA_CONFIG = {
    MQTT_URL:          'wss://da20fee687434cce93e355ebceb7da00.s2.eu.hivemq.cloud:8884/mqtt',
    MQTT_TOPIC:        'scg/cement/environment_monitoring/#',
    MQTT_CONFIG_TOPIC: 'scg/cement/environment_monitoring/config',
    MQTT_USER:         'esp32_sensorMonitor',
    MQTT_PASS:         'Mcl195088',
    SCRIPT_URL:        'https://script.google.com/macros/s/AKfycbx_q_ZFWH1iMhb_UZTEq2Ga-XUyj6P1u_Dw6bchAdSkv_M_OWR_oP9TDRfW_v7Phtei/exec',
    NODE_COUNT:        5,
    STALE_MS:          15000,
    SIREN_INTERVAL:    600,
    DEFAULT_WARN:      85,
    DEFAULT_CRIT:      95,
    FETCH_TIMEOUT:     10000,
    ALARM_SYNC_MS:     30000,
    BASE_MAP_WIDTH:    850,
    DEFAULT_PINS: {
        1: { top: 75, left: 27 },
        2: { top: 57, left: 38 },
        3: { top: 44, left: 52 },
        4: { top: 19, left: 63 },
        5: { top: 10, left: 78 }
    }
};
