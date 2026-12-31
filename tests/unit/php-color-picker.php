<?php
declare(strict_types=1);
require __DIR__.'/../../apps/frontend/templates/web-layout.php';
function check_picker(bool $ok): void { if (!$ok) throw new RuntimeException('Color picker test failed'); }
ob_start(); web_color_input('dark_red'); $html=ob_get_clean();
check_picker(count(WEB_COLOR_HEX)===16);
check_picker(array_keys(WEB_COLOR_HEX)===WEB_COLORS);
check_picker(str_contains($html,'<select name="color">'));
check_picker(str_contains($html,'value="dark_red" selected>Dark Red (#AA0000)'));
check_picker(substr_count($html,'<option ' )===16);
check_picker(str_contains($html,'nation-color-swatch'));
$css=file_get_contents(__DIR__.'/../../apps/frontend/public/assets/rep.css');
foreach (WEB_COLOR_HEX as $name => $hex) {
    check_picker(preg_match('/^[0-9A-F]{6}$/D', $hex) === 1);
    check_picker(str_contains($html, '#'.$hex));

    $pattern = sprintf(
        <<<'REGEX'
~\.nation-color-picker:has\(\s*option\[\s*value\s*=\s*(["']?)%s\1\s*\]:checked\s*\)\s+\.nation-color-swatch\s*\{\s*background-color\s*:\s*#([0-9a-f]{6}|[0-9a-f]{3})\s*;~i
REGEX
        , preg_quote($name, '~')
    );

    if (preg_match($pattern, $css, $match) !== 1) {
        throw new RuntimeException("Missing swatch rule for $name");
    }

    $actual = strtoupper($match[2]);

    if (strlen($actual) === 3) {
        $actual =
            $actual[0].$actual[0].
            $actual[1].$actual[1].
            $actual[2].$actual[2];
    }

    if ($actual !== $hex) {
        throw new RuntimeException(
            "Incorrect swatch for $name: expected #$hex, got #$actual"
        );
    }
}
echo "PHP color picker tests passed.\n";
