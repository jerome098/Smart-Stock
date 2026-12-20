<?php

namespace App\Http\Controllers;

use App\Models\Product;
use App\Models\StockIn;
use App\Models\Supplier;
use App\Services\ActivityLogger;
use App\Services\CapacityLimitService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;

class SupplierController extends Controller
{
    /**
     * Get active suppliers (or all suppliers when include_inactive=1).
     */
    public function getActive(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json([], 401);
        }

        $query = $request->boolean('include_inactive')
            ? Supplier::query()
            : Supplier::active();

        $suppliers = $query->latest('created_at')->get();

        return response()->json($suppliers);
    }

    /**
     * Store a newly created supplier.
     */
    public function store(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        if ($limitResp = CapacityLimitService::limitExceededResponse('suppliers')) {
            return $limitResp;
        }

        $validated = $request->validate([
            'name' => ['required', 'string', 'max:255', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\']+$/u'],
            'contact_person' => ['required', 'string', 'max:30', 'regex:/^[A-Za-zÑñ ]+$/u'],
            'phone' => ['required', 'string', 'max:20', 'regex:/^[0-9\s\-+()]+$/'],
            'email' => ['nullable', 'string', 'email', 'max:255', 'regex:/^[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}$/'],
        ], [
            'name.regex' => 'Supplier name contains disallowed special characters.',
            'contact_person.regex' => 'Contact person may only contain letters and spaces.',
            'phone.regex' => 'Phone number may only contain digits and spaces.',
            'email.regex' => 'Please enter a valid email address (e.g. name@company.com).',
        ]);
        $validated['email'] = isset($validated['email']) && trim((string) $validated['email']) !== ''
            ? trim((string) $validated['email'])
            : null;

        $dupErrors = $this->validateSupplierBusinessRules($validated);
        if (! empty($dupErrors)) {
            return response()->json([
                'message' => reset($dupErrors)[0],
                'errors' => $dupErrors,
            ], 422);
        }

        $supplier = Supplier::create($validated);

        ActivityLogger::safe(fn () => ActivityLogger::supplierCreated($user, $supplier));

        return response()->json(['message' => 'Supplier added successfully', 'supplier' => $supplier], 201);
    }

    /**
     * Update an existing supplier record (SS-124 / SS-144).
     */
    public function update(Request $request, int $id): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $supplier = Supplier::find($id);
        if (! $supplier) {
            return response()->json(['message' => 'Supplier not found.'], 404);
        }

        $validated = $request->validate([
            'name' => ['required', 'string', 'max:255', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\']+$/u'],
            'contact_person' => ['required', 'string', 'max:30', 'regex:/^[A-Za-zÑñ ]+$/u'],
            'phone' => ['required', 'string', 'max:20', 'regex:/^[0-9\s\-+()]+$/'],
            'email' => ['nullable', 'string', 'email', 'max:255', 'regex:/^[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}$/'],
        ], [
            'name.regex' => 'Supplier name contains disallowed special characters.',
            'contact_person.regex' => 'Contact person may only contain letters and spaces.',
            'phone.regex' => 'Phone number may only contain digits and spaces.',
            'email.regex' => 'Please enter a valid email address (e.g. name@company.com).',
        ]);
        $validated['email'] = isset($validated['email']) && trim((string) $validated['email']) !== ''
            ? trim((string) $validated['email'])
            : null;

        $dupErrors = $this->validateSupplierBusinessRules($validated, $supplier->id);
        if (! empty($dupErrors)) {
            return response()->json([
                'message' => reset($dupErrors)[0],
                'errors' => $dupErrors,
            ], 422);
        }

        $before = $supplier->only(['name', 'contact_person', 'phone', 'email']);
        $supplier->update($validated);

        ActivityLogger::safe(fn () => ActivityLogger::supplierUpdated($user, $supplier->fresh(), $before));

        return response()->json([
            'message' => 'Supplier updated successfully.',
            'supplier' => $supplier->fresh(),
        ]);
    }

    /**
     * Hard-delete a supplier.
     */
    public function destroy(int $id): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $supplier = Supplier::find($id);

        if (! $supplier) {
            return response()->json(['message' => 'Supplier not found.'], 404);
        }

        if (! $supplier->is_active) {
            return response()->json(['message' => 'Supplier is already deactivated.', 'affected_products' => 0]);
        }

        $affectedProducts = (int) StockIn::where('supplier_id', $supplier->id)
            ->distinct('product_id')
            ->count('product_id');

        $supplier->update(['is_active' => false]);

        ActivityLogger::safe(fn () => ActivityLogger::supplierRemoved($user, $supplier));

        return response()->json([
            'message' => 'Supplier deactivated.',
            'affected_products' => $affectedProducts,
        ]);
    }

    /**
     * Reactivate a deactivated supplier.
     */
    public function activate(int $id): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $supplier = Supplier::find($id);
        if (! $supplier) {
            return response()->json(['message' => 'Supplier not found.'], 404);
        }

        if ($supplier->is_active) {
            return response()->json(['message' => 'Supplier is already active.', 'supplier' => $supplier]);
        }

        $before = ['is_active' => false];
        $supplier->update(['is_active' => true]);

        ActivityLogger::safe(fn () => ActivityLogger::supplierUpdated($user, $supplier->fresh(), $before));

        return response()->json([
            'message' => 'Supplier activated successfully.',
            'supplier' => $supplier->fresh(),
        ]);
    }

    /**
     * Seed selected sample hardware suppliers (defaults to all 7 when no indices are provided).
     */
    public function seed(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $samples = [
            ['name' => 'Metro Hardware Trading', 'contact_person' => 'Ramon Reyes', 'phone' => '0917-555-0101', 'email' => 'sales@metrohardware.ph'],
            ['name' => 'BuildRight Supply Corp.', 'contact_person' => 'Elena Cruz', 'phone' => '0918-555-0102', 'email' => 'orders@buildright.ph'],
            ['name' => 'PrimeCoat & Electrical Co.', 'contact_person' => 'Marco Santos', 'phone' => '0919-555-0103', 'email' => 'dispatch@primecoat.ph'],
            ['name' => 'FlowLine Plumbing Depot', 'contact_person' => 'Liza Mendoza', 'phone' => '0920-555-0104', 'email' => 'supply@flowline.ph'],
            ['name' => 'VoltEdge Electrical Supplies', 'contact_person' => 'Carlos Villanueva', 'phone' => '0921-555-0105', 'email' => 'sales@voltedge.ph'],
            ['name' => 'SteelGrip Fasteners Inc.', 'contact_person' => 'Grace Bautista', 'phone' => '0922-555-0106', 'email' => 'orders@steelgrip.ph'],
            ['name' => 'Apex Power Tools Distribution', 'contact_person' => 'Dennis Aquino', 'phone' => '0923-555-0107', 'email' => 'support@apexpowertools.ph'],
        ];

        $rawIndices = $request->input('indices');
        if (is_array($rawIndices)) {
            $selectedIndices = array_values(array_unique(array_filter(
                array_map('intval', $rawIndices),
                fn (int $idx) => $idx >= 0 && $idx < count($samples),
            )));
            if (empty($selectedIndices)) {
                return response()->json(['message' => 'Please select at least one supplier to add.'], 422);
            }
        } else {
            $selectedIndices = range(0, count($samples) - 1);
        }

        $created = 0;

        foreach ($selectedIndices as $idx) {
            $sample = $samples[$idx];
            $baseName = $sample['name'];
            $name = $baseName;
            $suffix = 2;

            while (Supplier::active()->where('name', $name)->exists()) {
                $name = "{$baseName} ({$suffix})";
                $suffix++;
            }

            Supplier::create([
                'name' => $name,
                'contact_person' => $sample['contact_person'],
                'phone' => $sample['phone'],
                'email' => $sample['email'],
                'is_active' => true,
            ]);
            $created++;
        }

        $label = $created === 1 ? 'supplier' : 'suppliers';

        return response()->json([
            'message' => "{$created} sample {$label} added.",
            'created' => $created,
        ], 201);
    }

    /**
     * Hard-delete all suppliers.
     */
    public function destroyAll(): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $count = Supplier::count();

        if ($count === 0) {
            return response()->json(['message' => 'No suppliers to delete.', 'affected_products' => 0]);
        }

        Supplier::query()->delete();

        return response()->json([
            'message' => "All suppliers permanently deleted ({$count}).",
            'affected_products' => 0,
        ]);
    }

    /**
     * Enforce PH 09xx mobile format and prevent duplicate or near-duplicate supplier names/emails.
     *
     * @return array<string, list<string>>
     */
    private function validateSupplierBusinessRules(array $validated, ?int $ignoreId = null): array
    {
        $errors = [];

        $phoneDigits = preg_replace('/\D/', '', (string) ($validated['phone'] ?? ''));
        if (! preg_match('/^09\d{9}$/', $phoneDigits)) {
            $errors['phone'] = ['Phone number must start with 09 and be 11 digits (e.g. 0917 123 1234).'];
        }

        $normalizeKey = static fn (string $value): string => strtolower((string) preg_replace('/[^a-z0-9]/i', '', $value));
        $normalizeSingular = static fn (string $value): string => strtolower((string) preg_replace(
            '/\s+/',
            '',
            (string) preg_replace('/\b([a-z]{3,})s\b/i', '$1', (string) preg_replace('/[^a-z0-9\s]/i', ' ', $value))
        ));

        $incomingKey = $normalizeKey((string) $validated['name']);
        $incomingSingular = $normalizeSingular((string) $validated['name']);

        $allSuppliers = Supplier::query()
            ->when($ignoreId !== null, fn ($q) => $q->where('id', '!=', $ignoreId))
            ->get(['id', 'name', 'email']);

        foreach ($allSuppliers as $existing) {
            $existingKey = $normalizeKey((string) $existing->name);
            $existingSingular = $normalizeSingular((string) $existing->name);

            $isNearMatch = $incomingKey === $existingKey
                || $incomingSingular === $existingSingular
                || (strlen($incomingKey) >= 4 && strlen($existingKey) >= 4 && levenshtein($incomingKey, $existingKey) <= 1);

            if ($isNearMatch) {
                $errors['name'] = ["A similar supplier (\"{$existing->name}\") already exists."];
                break;
            }
        }

        if (! empty($validated['email'])) {
            $incomingEmail = strtolower(trim((string) $validated['email']));
            foreach ($allSuppliers as $existing) {
                if (! empty($existing->email) && strtolower(trim((string) $existing->email)) === $incomingEmail) {
                    $errors['email'] = ['A supplier with this email already exists.'];
                    break;
                }
            }
        }

        return $errors;
    }

    /**
     * Resolve the authenticated user used for ownership checks.
     */
    protected function currentUser(): ?\App\Models\User
    {
        return Auth::user();
    }
}