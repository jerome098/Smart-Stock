<?php

namespace Tests\Feature;

use App\Models\Supplier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Jira SS-146 (Parent SS-124: Edit / Delete Supplier Records)
 * [Testing] Test editing supplier details and delete/archive behavior
 */
class SS_146_EditAndDeleteSuppliersTest extends TestCase
{
    use RefreshDatabase;

    public function test_ss146_edit_supplier_and_archive_behavior(): void
    {
        $admin = User::factory()->create([
            'name' => 'Supplier Edit Admin',
            'username' => 'supeditadmin',
            'email' => 'supeditadmin@example.com',
            'password' => Hash::make('123456'),
            'role' => 'admin',
            'is_active' => true,
        ]);

        $supplier = Supplier::create([
            'name' => 'FlowLine Plumbing Depot',
            'contact_person' => 'Liza Mendoza',
            'phone' => '0920-555-0104',
            'email' => 'supply@flowline.ph',
            'is_active' => true,
        ]);

        // Edit supplier
        $this->actingAs($admin)->putJson("/api/suppliers/{$supplier->id}", [
            'name' => 'FlowLine Plumbing Corp.',
            'contact_person' => 'Liza Mendoza',
            'phone' => '0920-555-9999',
            'email' => 'sales@flowline.ph',
        ])->assertOk();

        $this->assertDatabaseHas('suppliers', [
            'id' => $supplier->id,
            'name' => 'FlowLine Plumbing Corp.',
            'email' => 'sales@flowline.ph',
        ]);

        // Delete/archive supplier (soft-deactivates supplier)
        $this->actingAs($admin)->deleteJson("/api/suppliers/{$supplier->id}")
            ->assertOk();

        $this->assertFalse((bool) $supplier->fresh()->is_active);
    }
}
